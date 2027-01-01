import type { Track } from "@looptone/core";
import { karaokeUrl, streamUrl } from "../api";
import type { Live } from "../karaoke/live";
import type { FromPage } from "../karaoke/player.worklet";
import playerUrl from "../karaoke/player.worklet?worker&url";
import {
  followSpot,
  getKaraoke,
  instrumentalOf,
  liveKaraoke,
  subscribeKaraoke,
} from "./karaokeStore";
import { loudnessOf } from "./loudness";
import { BANDS, normalizationGain, SLEEP_FADE_S, type Sleep, transition } from "./sound";
import { getSleep, getSound, setSleep, subscribe } from "./soundStore";

/** The media events the app listens to, passed on from the deck that plays now. */
const FORWARD = [
  "play",
  "pause",
  "playing",
  "waiting",
  "canplay",
  "timeupdate",
  "durationchange",
  "seeking",
  "seeked",
  "loadstart",
  "emptied",
  "error",
  "ended",
  "ratechange",
] as const;

/**
 * Events of a deck that changes to or from a song's instrumental, which the app must not hear: to
 * it the song plays on. The swap ends once the deck plays again, or can play when it was paused.
 */
const SWAP_QUIET = new Set<string>([
  "play",
  "pause",
  "waiting",
  "canplay",
  "durationchange",
  "seeking",
  "seeked",
  "loadstart",
  "emptied",
]);

/**
 * One audio element and the song in it. `src` is the song's own sound or its instrumental;
 * `swapping` is set while it changes from one to the other.
 */
type Deck = {
  readonly el: HTMLAudioElement;
  track: Track | null;
  loudnessDb: number | null;
  src: string;
  swapping: "playing" | "paused" | null;
};

/** The URL a song plays from: its instrumental while karaoke is on for it and it is made. */
const srcOf = (track: Track): string => {
  const voices = instrumentalOf(track.id);
  return voices ? karaokeUrl(track.id, voices) : streamUrl(track.id);
};

/**
 * Karaoke's own player (player.worklet.ts), which plays a deck's song from memory with its singer
 * turned down. The deck plays on, unheard, so that the song's time, its end and what follows work
 * as ever, and the player keeps to the deck's time.
 */
type Karaoke = {
  readonly live: Live;
  readonly deck: Deck;
  readonly node: AudioWorkletNode;
  /** The player is heard instead of the deck. */
  heard: boolean;
};

/** Changing between a deck and karaoke's player: too short to hear, long enough not to click. */
const SWITCH_S = 0.01;

/** deck, or karaoke's player → normalization → crossfade → equalizer → sleep fade → volume → speakers. */
type Graph = {
  readonly ctx: AudioContext;
  /** Silences a deck while karaoke's player plays its song. */
  readonly own: readonly [GainNode, GainNode];
  readonly level: readonly [GainNode, GainNode];
  readonly fade: readonly [GainNode, GainNode];
  readonly eq: readonly BiquadFilterNode[];
  readonly sleep: GainNode;
  readonly master: GainNode;
};

/** The peaking bands are an octave wide. */
const BAND_Q = 1.41;

/** Equal-power curves: the two songs together stay as loud as one through a crossfade. */
const FADE_IN = Float32Array.from({ length: 64 }, (_, i) => Math.sin((i / 63) * (Math.PI / 2)));
const FADE_OUT = FADE_IN.slice().reverse();

/** Move a setting smoothly while sound plays, so that it never clicks; set it outright before. */
function glide(param: AudioParam, value: number, ctx: AudioContext, seconds: number): void {
  if (ctx.state === "running") param.setTargetAtTime(value, ctx.currentTime, seconds);
  else param.value = value;
}

/**
 * What plays the music: two audio elements mixed through Web Audio, so that the next song can
 * start before the current one ends. To the rest of the app it is one audio element: the
 * properties and events of the deck that plays now, with volume and mute applied after the mix.
 */
export class Output extends EventTarget {
  private readonly decks: readonly [Deck, Deck];
  private now = 0;
  /** Built on the first play: a browser starts audio only after a click. */
  private graph: Graph | null = null;
  private next: Track | null = null;
  private level: number;
  private silent = false;
  /** The song the engine moved to by itself, until the queue catches up with it. */
  private handedOff: Track | null = null;
  private startTimer = 0;
  /** The deck fading out after a crossfade started. */
  private fading: { deck: Deck; timer: number } | null = null;
  private sleep: Sleep = { kind: "off" };
  private sleepTimers: number[] = [];
  private sleepFading = false;
  private karaoke: Karaoke | null = null;
  /** Loads karaoke's player into the audio engine, once. */
  private playerCode: Promise<void> | null = null;

  /** `startS`: where the song restored from last time waits, until the first song loads. */
  constructor(
    volume: number,
    private startS = 0,
  ) {
    super();
    this.level = volume;
    const deck = (): Deck => {
      const el = new Audio();
      el.preload = "auto";
      return { el, track: null, loudnessDb: null, src: "", swapping: null };
    };
    this.decks = [deck(), deck()];
    for (const d of this.decks)
      for (const type of FORWARD)
        d.el.addEventListener(type, () => {
          if (d === this.karaoke?.deck) this.followDeck();
          if (this.duringSwap(d, type)) return;
          if (d === this.active) this.onEvent(type);
        });
  }

  private get active(): Deck {
    return this.decks[this.now] as Deck;
  }

  private get idle(): Deck {
    return this.decks[1 - this.now] as Deck;
  }

  // The audio element's face.

  /** The song in the deck that plays now. */
  get track(): Track | null {
    return this.active.track;
  }
  get paused(): boolean {
    return this.active.el.paused;
  }
  get error(): MediaError | null {
    return this.active.el.error;
  }
  get readyState(): number {
    return this.active.el.readyState;
  }
  get duration(): number {
    return this.active.el.duration;
  }
  get playbackRate(): number {
    return this.active.el.playbackRate;
  }
  get currentTime(): number {
    return this.track ? this.active.el.currentTime : this.startS;
  }
  set currentTime(seconds: number) {
    if (this.track) {
      this.active.el.currentTime = seconds;
      return;
    }
    this.startS = seconds;
    this.dispatchEvent(new Event("seeking"));
  }
  get volume(): number {
    return this.level;
  }
  set volume(volume: number) {
    this.level = volume;
    this.applyMaster();
    this.dispatchEvent(new Event("volumechange"));
  }
  get muted(): boolean {
    return this.silent;
  }
  set muted(muted: boolean) {
    this.silent = muted;
    this.applyMaster();
    this.dispatchEvent(new Event("volumechange"));
  }

  play(): Promise<void> {
    const { ctx } = this.build();
    if (ctx.state !== "running") ctx.resume().catch(() => {});
    return this.active.el.play();
  }

  pause(): void {
    this.endCrossfade();
    this.active.el.pause();
  }

  // What the player asks of it.

  /**
   * Make `track` the song that plays, from `fromMs`. False when it already plays because the
   * engine moved to it at the end of the last song: the caller must not start it again.
   */
  load(track: Track, fromMs: number): boolean {
    const adopted = this.handedOff?.id === track.id && fromMs === 0;
    this.handedOff = null;
    if (adopted) return false;
    this.clearStart();
    this.endCrossfade();
    // The next song may be loaded already, as when the user skips to it.
    const swap =
      this.active.track?.id !== track.id && this.idle.track?.id === track.id && !this.idle.el.error;
    if (swap) {
      this.active.el.pause();
      this.now = 1 - this.now;
    }
    const deck = this.active;
    if (deck.track?.id !== track.id || deck.el.error) this.setTrack(deck, track);
    deck.el.currentTime = fromMs / 1000;
    if (swap) this.announce();
    return true;
  }

  stop(): void {
    this.handedOff = null;
    this.clearStart();
    this.pause();
  }

  /** The song that plays when the current one ends, or null when playback stops there. */
  setNext(track: Track | null): void {
    if (track?.id !== this.next?.id) this.clearStart();
    this.next = track;
  }

  /**
   * Follow the sound settings, the sleep timer and karaoke. Returns the function that stops
   * following.
   */
  connect(): () => void {
    const update = () => {
      this.clearStart();
      this.applySettings();
      this.applyKaraoke();
      if (getSleep() !== this.sleep) this.applySleep(getSleep());
    };
    update();
    const unsubscribe = subscribe(update);
    const unsubscribeKaraoke = subscribeKaraoke(() => this.applyKaraoke());
    followSpot(() => ({
      seconds: this.currentTime,
      playing: !this.paused,
      duration: Number.isFinite(this.duration) ? this.duration : 0,
    }));
    return () => {
      unsubscribe();
      unsubscribeKaraoke();
      this.applySleep({ kind: "off" });
    };
  }

  // The engine.

  private build(): Graph {
    if (this.graph) return this.graph;
    const ctx = new AudioContext();
    const gain = () => ctx.createGain();
    const eq = BANDS.map((hz, i) => {
      const filter = ctx.createBiquadFilter();
      filter.type = i === 0 ? "lowshelf" : i === BANDS.length - 1 ? "highshelf" : "peaking";
      filter.frequency.value = hz;
      filter.Q.value = BAND_Q;
      return filter;
    });
    const sleep = gain();
    const master = gain();
    [...eq, sleep, master, ctx.destination].reduce((from, to) => {
      from.connect(to);
      return to;
    });
    const own = [gain(), gain()] as const;
    const level = [gain(), gain()] as const;
    const fade = [gain(), gain()] as const;
    this.decks.forEach((d, i) => {
      ctx
        .createMediaElementSource(d.el)
        .connect(own[i] as GainNode)
        .connect(level[i] as GainNode)
        .connect(fade[i] as GainNode)
        .connect(eq[0] as BiquadFilterNode);
    });
    this.graph = { ctx, own, level, fade, eq, sleep, master };
    this.applySettings();
    this.applyKaraoke();
    return this.graph;
  }

  private applySettings(): void {
    const g = this.graph;
    if (!g) return;
    const { eq } = getSound();
    g.eq.forEach((filter, i) => {
      glide(filter.gain, eq[i] ?? 0, g.ctx, 0.02);
    });
    for (const deck of this.decks) this.applyLevel(deck);
    this.applyMaster();
  }

  /**
   * Karaoke was turned on or off, or more of its song was made: each deck changes to what its song
   * should play from, at the same second, and keeps playing if it was.
   */
  private applyKaraoke(): void {
    this.playLive();
    for (const deck of this.decks) {
      // A song fading out ends as it is.
      if (!deck.track || deck === this.fading?.deck) continue;
      const src = srcOf(deck.track);
      if (src === deck.src || (src === streamUrl(deck.track.id) && this.holds(deck))) continue;
      const at = deck.el.currentTime;
      deck.swapping = deck.el.paused ? "paused" : "playing";
      deck.src = src;
      deck.el.src = src;
      deck.el.currentTime = at;
      if (deck.swapping === "playing") deck.el.play().catch(() => {});
    }
  }

  /**
   * What a deck plays is good until its song can play live, and after that nobody hears the deck.
   * An instrumental would otherwise stop for a singer who leaves again in a moment.
   */
  private holds(deck: Deck): boolean {
    if (!deck.track || !liveKaraoke(deck.track.id)) return false;
    return getKaraoke().on === deck.track.id || (this.karaoke?.deck === deck && this.karaoke.heard);
  }

  /** Give the song whose singer is taken out live to karaoke's player, or take it back. */
  private playLive(): void {
    const g = this.graph;
    const { track } = this.active;
    const live = track && liveKaraoke(track.id);
    const { karaoke } = this;
    if (karaoke && karaoke.live !== live) {
      // The last song's player fades out with it.
      if (karaoke.deck === this.fading?.deck) return;
      this.endLive();
    }
    if (!g || !live) return;
    if (this.karaoke && this.karaoke.deck !== this.active) this.moveLive(this.karaoke);
    if (!this.karaoke) {
      this.playerCode ??= g.ctx.audioWorklet.addModule(playerUrl);
      this.playerCode.then(
        () => {
          // The song may be another one by now, or have its player already.
          if (this.karaoke || this.active.track !== track || liveKaraoke(track.id) !== live) return;
          const node = new AudioWorkletNode(g.ctx, "karaoke", {
            numberOfInputs: 0,
            outputChannelCount: [2],
          });
          node.connect(g.level[this.now] as GainNode);
          this.karaoke = { live, deck: this.active, node, heard: false };
          this.tellPlayer({ type: "sound", port: live.player }, [live.player]);
          this.followDeck();
        },
        () => {
          this.playerCode = null;
        },
      );
      return;
    }
    this.followDeck();
  }

  /** The same song started over in the other deck: its player goes along. */
  private moveLive({ live, deck, node, heard }: Karaoke): void {
    node.disconnect();
    node.connect(this.graph?.level[this.now] as GainNode);
    this.karaoke = { live, deck: this.active, node, heard };
    this.silence(this.active, heard);
    if (deck !== this.fading?.deck) this.silence(deck, false);
  }

  private tellPlayer(message: FromPage, moved: Transferable[] = []): void {
    this.karaoke?.node.port.postMessage(message, moved);
  }

  /** Keep karaoke's player at its deck's spot, and let it be heard once it can take over. */
  private followDeck(): void {
    const { karaoke, graph: g } = this;
    if (!karaoke || !g) return;
    const { live, deck } = karaoke;
    const { el } = deck;
    const on = getKaraoke().on === live.track.id;
    const seconds = el.currentTime;
    const stopped = el.paused || el.seeking || el.readyState < HTMLMediaElement.HAVE_FUTURE_DATA;
    live.follow({ seconds, playing: !stopped });
    // From then on it plays the song by itself, with its singer wherever they are not taken out yet.
    const heard = live.has(seconds) && (karaoke.heard || (on && live.covers(seconds)));
    // Karaoke goes off with the next song, but not for the end of this one.
    if (deck !== this.fading?.deck)
      this.tellPlayer({ type: "singer", level: on ? getKaraoke().singer : 1 });
    if (stopped || !heard) this.tellPlayer({ type: "pause" });
    else this.tellPlayer({ type: "play", at: seconds, time: g.ctx.currentTime });
    if (heard === karaoke.heard) return;
    karaoke.heard = heard;
    this.silence(deck, heard);
  }

  /** Silence a deck because karaoke's player plays its song, or let it be heard again. */
  private silence(deck: Deck, silent: boolean): void {
    const g = this.graph;
    const own = g?.own[this.decks.indexOf(deck)];
    if (g && own) glide(own.gain, silent ? 0 : 1, g.ctx, SWITCH_S / 3);
  }

  private endLive(): void {
    const { karaoke } = this;
    if (!karaoke) return;
    this.tellPlayer({ type: "pause" });
    this.karaoke = null;
    this.silence(karaoke.deck, false);
    // Its last samples fade out first.
    window.setTimeout(() => {
      karaoke.node.port.postMessage({ type: "close" } satisfies FromPage);
      karaoke.node.disconnect();
    }, 200);
  }

  /**
   * True for an event of a swap that the app must not hear. A failed instrumental goes back to the
   * song's own sound instead of failing the song.
   */
  private duringSwap(deck: Deck, type: string): boolean {
    if (!deck.swapping) return false;
    if (type === "error" && deck.track && deck.src !== streamUrl(deck.track.id)) {
      const at = deck.el.currentTime;
      deck.src = streamUrl(deck.track.id);
      deck.el.src = deck.src;
      deck.el.currentTime = at;
      if (deck.swapping === "playing") deck.el.play().catch(() => {});
      return true;
    }
    const done =
      (deck.swapping === "playing" && type === "playing") ||
      (deck.swapping === "paused" && type === "canplay");
    if (done) {
      deck.swapping = null;
      return type === "canplay";
    }
    return SWAP_QUIET.has(type);
  }

  private applyLevel(deck: Deck): void {
    const g = this.graph;
    if (!g) return;
    const gain = getSound().normalize ? normalizationGain(deck.loudnessDb) : 1;
    const node = g.level[this.decks.indexOf(deck)];
    if (node) glide(node.gain, gain, g.ctx, 0.05);
  }

  /** Volume, less the equalizer's highest boost, so that boosting a band never clips. */
  private applyMaster(): void {
    const g = this.graph;
    if (!g) return;
    const headroomDb = Math.max(0, ...getSound().eq);
    const gain = this.silent ? 0 : this.level * 10 ** (-headroomDb / 20);
    glide(g.master.gain, gain, g.ctx, 0.01);
  }

  private setTrack(deck: Deck, track: Track): void {
    if (this.karaoke?.deck === deck) this.endLive();
    deck.track = track;
    deck.loudnessDb = null;
    deck.swapping = null;
    deck.src = srcOf(track);
    deck.el.src = deck.src;
    this.applyLevel(deck);
    loudnessOf(track).then((db) => {
      if (deck.track !== track) return;
      deck.loudnessDb = db;
      this.applyLevel(deck);
    });
  }

  private onEvent(type: (typeof FORWARD)[number]): void {
    if (type === "timeupdate") this.tick();
    if (type === "seeking" || type === "pause") this.clearStart();
    // The sleep timer stops playback at the end of the song, so the queue must not move on.
    if (type === "ended" && getSleep().kind === "endOfSong") {
      setSleep({ kind: "off" });
      return;
    }
    this.dispatchEvent(new Event(type));
  }

  private tick(): void {
    const { el } = this.active;
    if (el.paused) return;
    if (getSleep().kind === "endOfSong") {
      const remaining = el.duration - el.currentTime;
      if (remaining <= 0.5) {
        this.pause();
        setSleep({ kind: "off" });
      } else if (remaining <= SLEEP_FADE_S) this.fadeOutForSleep(remaining);
      return;
    }
    const step = transition(el.currentTime, el.duration, getSound().crossfadeS);
    if (step.kind === "wait" || !this.next) return;
    this.preload(this.next);
    if (step.kind === "start" && !this.startTimer)
      this.startTimer = window.setTimeout(
        () => this.handoff(),
        (step.inS * 1000) / (el.playbackRate || 1),
      );
  }

  private preload(track: Track): void {
    const deck = this.idle;
    // Still fading out the last song.
    if (this.fading?.deck === deck) return;
    if (deck.track?.id !== track.id || deck.el.error) this.setTrack(deck, track);
    // A deck left mid-song, as by "previous", plays the song again from its start.
    else if (deck.el.currentTime !== 0) deck.el.currentTime = 0;
  }

  /** Start the next song in the idle deck, crossfading when the setting asks for it. */
  private handoff(): void {
    this.startTimer = 0;
    const from = this.active;
    const to = this.idle;
    const step = transition(from.el.currentTime, from.el.duration, getSound().crossfadeS);
    const ready =
      this.next &&
      to.track?.id === this.next.id &&
      !to.el.error &&
      to.el.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
    // Not ready: the song ends, and the player starts the next one the usual way.
    if (from.el.paused || step.kind !== "start" || !ready || getSleep().kind === "endOfSong")
      return;
    this.handedOff = to.track;
    // The queue moves on, and the player records the song as played to its end.
    this.dispatchEvent(new Event("ended"));
    this.now = 1 - this.now;
    const g = this.graph;
    if (g) {
      const i = this.decks.indexOf(to);
      const fadeIn = g.fade[i] as GainNode;
      const fadeOut = g.fade[1 - i] as GainNode;
      fadeIn.gain.cancelScheduledValues(0);
      fadeOut.gain.cancelScheduledValues(0);
      if (step.fadeS > 0) {
        const at = g.ctx.currentTime;
        fadeIn.gain.setValueCurveAtTime(FADE_IN, at, step.fadeS);
        fadeOut.gain.setValueCurveAtTime(FADE_OUT, at, step.fadeS);
        this.fading = {
          deck: from,
          timer: window.setTimeout(() => this.endCrossfade(), step.fadeS * 1000 + 100),
        };
      } else fadeIn.gain.value = 1;
    }
    this.playLive();
    // With no crossfade the last song plays out its final few ms and stops on its own.
    to.el.play().catch(() => {});
    this.announce();
  }

  /** Stop the deck that fades out, now or because its fade is over, and bring both to full. */
  private endCrossfade(): void {
    const f = this.fading;
    if (!f) return;
    this.fading = null;
    window.clearTimeout(f.timer);
    f.deck.el.pause();
    if (this.karaoke?.deck !== f.deck) this.silence(f.deck, false);
    this.playLive();
    const g = this.graph;
    if (!g) return;
    const at = g.ctx.currentTime;
    for (const [i, fade] of g.fade.entries()) {
      fade.gain.cancelScheduledValues(0);
      // The stopped deck stays silent while its last samples drain, then goes back to full.
      if (this.decks[i] === f.deck) {
        fade.gain.setValueAtTime(0, at);
        fade.gain.setValueAtTime(1, at + 0.1);
      } else fade.gain.setTargetAtTime(1, at, 0.03);
    }
  }

  private clearStart(): void {
    window.clearTimeout(this.startTimer);
    this.startTimer = 0;
  }

  /** The deck that plays now changed: tell the listeners to read its state. */
  private announce(): void {
    this.dispatchEvent(new Event("durationchange"));
    this.dispatchEvent(new Event("timeupdate"));
  }

  private applySleep(sleep: Sleep): void {
    this.sleep = sleep;
    for (const timer of this.sleepTimers) window.clearTimeout(timer);
    this.sleepTimers = [];
    this.restoreSleepGain();
    if (sleep.kind !== "at") return;
    const ms = sleep.at - Date.now();
    this.sleepTimers = [
      window.setTimeout(
        () => this.fadeOutForSleep(Math.min(SLEEP_FADE_S, ms / 1000)),
        ms - SLEEP_FADE_S * 1000,
      ),
      window.setTimeout(() => {
        this.pause();
        setSleep({ kind: "off" });
      }, ms),
    ];
  }

  private fadeOutForSleep(seconds: number): void {
    const g = this.graph;
    if (!g || this.sleepFading || this.paused) return;
    this.sleepFading = true;
    const { gain } = g.sleep;
    const at = g.ctx.currentTime;
    gain.cancelScheduledValues(0);
    gain.setValueAtTime(gain.value, at);
    gain.linearRampToValueAtTime(0, at + Math.max(0.1, seconds));
  }

  private restoreSleepGain(): void {
    const g = this.graph;
    if (!this.sleepFading || !g) return;
    this.sleepFading = false;
    g.sleep.gain.cancelScheduledValues(0);
    g.sleep.gain.setTargetAtTime(1, g.ctx.currentTime + 0.1, 0.05);
  }
}

/** What the rest of the app knows of Output, and of its stand-in on an iPhone (iosOutput.ts). */
export type PlayerAudio = EventTarget &
  Pick<
    Output,
    | "track"
    | "paused"
    | "readyState"
    | "duration"
    | "playbackRate"
    | "currentTime"
    | "volume"
    | "muted"
    | "play"
    | "pause"
    | "load"
    | "stop"
    | "setNext"
  > & {
    readonly error: object | null;
    /** `onSkip` hears the lock screen's next and previous, where the page doesn't get them itself. */
    connect: (onSkip: (back: boolean) => void) => () => void;
  };
