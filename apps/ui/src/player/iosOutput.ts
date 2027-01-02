import type { Track } from "@looptone/core";
import { streamUrl } from "../api";
import type { Live } from "../karaoke/live";
import type { FromWorkerToPlayer } from "../karaoke/player.worklet";
import { followSpot, getKaraoke, liveKaraoke, subscribeKaraoke } from "./karaokeStore";
import { loudnessOf } from "./loudness";
import { normalizationGain, type Sleep } from "./sound";
import { getSleep, getSound, setSleep, subscribe } from "./soundStore";

/** A song as the app's player needs it (apps/native/player/src/engine.rs). */
type IosSong = {
  id: string;
  url: string;
  title: string;
  artist: string;
  album: string;
  artworkUrl: string;
  gain: number;
};

export type IosCommand =
  | { type: "load"; song: IosSong; fromS: number }
  | { type: "play" }
  | { type: "pause" }
  | { type: "seek"; seconds: number }
  | { type: "next"; song: IosSong | null }
  | { type: "gain"; id: string; gain: number }
  | { type: "karaoke"; id: string | null; on: boolean; singer: number }
  | { type: "settings"; volume: number; crossfadeS: number; sleep: Sleep };

/**
 * What karaoke made of a song (apps/native/src-tauri/src/ios.rs): 16-bit sound, all of the left
 * channel and then all of the right, and what it is.
 */
export type IosSound = {
  body: Uint8Array<ArrayBuffer>;
  headers: { song: string; kind: "tape" | "music"; from: string; shift: string };
};

/** `seq` counts the page's commands: a state names the last one it knows of. */
export type IosMessage = { seq: number; command: IosCommand };

export type IosEvent =
  | {
      type: "state";
      seq: number;
      id: string | null;
      playing: boolean;
      waiting: boolean;
      position: number;
      duration: number;
      failed: boolean;
    }
  | { type: "ended"; next: string | null }
  | { type: "slept" }
  | { type: "skip"; back: boolean };

declare global {
  interface Window {
    /** What the iPhone app's player tells the page. */
    looptonePlayer?: (event: IosEvent) => void;
  }
}

/** While the song plays, its time is announced this often, as an audio element does. */
const TICK_MS = 250;

const FAILED = { message: "The song can't be played" };

/**
 * What plays the music in the iPhone app. iOS stops a page's sound when the screen locks, so there
 * the app itself plays it, with the crossfade, the sleep timer and the lock screen. To the rest of
 * the page this is the same as Output: one audio element, with its properties and events.
 */
export class IosOutput extends EventTarget {
  private song: Track | null = null;
  private next: Track | null = null;
  /** The song the app moved to by itself, until the queue catches up with it. */
  private handedOff: Track | null = null;
  private playing = false;
  private waiting = false;
  private failed = false;
  /** Where the song was at the time `at`. */
  private position: number;
  private at = 0;
  private length = Number.NaN;
  private level: number;
  private silent = false;
  private seq = 0;
  /** Commands go one at a time: two on their way at once could change places. */
  private sending: Promise<unknown> = Promise.resolve();
  private gains = new Map<string, number>();
  /** Takes the singer out of the song that plays. The app mixes what it makes. */
  private live: Live | null = null;
  /** What the app was last told of karaoke. */
  private karaoke = { on: false, singer: 0 };

  /** `startS`: where the song restored from last time waits, until the first song loads. */
  constructor(
    volume: number,
    startS: number,
    private readonly invoke: (message: IosMessage) => Promise<unknown>,
    private readonly sendSound: (sound: IosSound) => Promise<unknown>,
  ) {
    super();
    this.level = volume;
    this.position = startS;
  }

  get track(): Track | null {
    return this.song;
  }
  get paused(): boolean {
    return !this.playing;
  }
  get error(): object | null {
    return this.failed ? FAILED : null;
  }
  get readyState(): number {
    return this.waiting || !this.song ? 0 : 4;
  }
  get duration(): number {
    return this.length;
  }
  get playbackRate(): number {
    return 1;
  }
  get currentTime(): number {
    if (!this.playing || this.waiting) return this.position;
    const now = this.position + (performance.now() - this.at) / 1000;
    return this.length > 0 ? Math.min(now, this.length) : now;
  }
  set currentTime(seconds: number) {
    this.moveTo(seconds);
    if (this.song) this.send({ type: "seek", seconds });
    this.emit("seeking");
    if (this.song) this.emit("seeked");
  }
  get volume(): number {
    return this.level;
  }
  set volume(volume: number) {
    this.level = volume;
    this.sendSettings();
    this.emit("volumechange");
  }
  get muted(): boolean {
    return this.silent;
  }
  set muted(muted: boolean) {
    this.silent = muted;
    this.sendSettings();
    this.emit("volumechange");
  }

  play(): Promise<void> {
    if (!this.song) return Promise.resolve();
    this.failed = false;
    this.moveTo(this.currentTime);
    this.playing = true;
    this.waiting = true;
    this.send({ type: "play" });
    this.emit("play");
    return Promise.resolve();
  }

  pause(): void {
    if (!this.playing) return;
    this.moveTo(this.currentTime);
    this.playing = false;
    this.waiting = false;
    this.send({ type: "pause" });
    this.emit("pause");
  }

  /** As in Output: false when `track` already plays because it followed the last song by itself. */
  load(track: Track, fromMs: number): boolean {
    const adopted = this.handedOff?.id === track.id && fromMs === 0;
    this.handedOff = null;
    if (adopted) return false;
    this.become(track, fromMs / 1000);
    this.playing = false;
    this.waiting = false;
    this.send({ type: "load", song: this.forApp(track), fromS: fromMs / 1000 });
    this.emit("loadstart");
    this.emit("timeupdate");
    return true;
  }

  stop(): void {
    this.handedOff = null;
    // The app may have moved on to a song that the queue has dropped since.
    if (this.playing) this.pause();
    else this.send({ type: "pause" });
  }

  setNext(track: Track | null): void {
    this.next = track;
    this.send({ type: "next", song: track && this.forApp(track) });
  }

  /**
   * Follow the app's player, the sound settings and the sleep timer. `onSkip` hears the lock
   * screen's next and previous. Returns the function that stops following.
   */
  connect(onSkip: (back: boolean) => void): () => void {
    window.looptonePlayer = (event) => this.hear(event, onSkip);
    // A song may still play from before the page was loaded anew.
    this.send({ type: "pause" });
    let normalize = getSound().normalize;
    const update = () => {
      this.sendSettings();
      if (getSound().normalize === normalize) return;
      normalize = getSound().normalize;
      for (const track of [this.song, this.next])
        if (track) this.send({ type: "gain", id: track.id, gain: this.gainOf(track) });
    };
    update();
    const unsubscribe = subscribe(update);
    followSpot(() => ({ ...this.spot(), duration: this.length || 0 }));
    const unsubscribeKaraoke = subscribeKaraoke(() => this.applyKaraoke());
    const timer = window.setInterval(() => {
      if (this.playing && !this.waiting) this.emit("timeupdate");
    }, TICK_MS);
    return () => {
      delete window.looptonePlayer;
      unsubscribe();
      unsubscribeKaraoke();
      window.clearInterval(timer);
    };
  }

  private emit(type: string): void {
    this.dispatchEvent(new Event(type));
    this.live?.follow(this.spot());
  }

  private spot() {
    return { seconds: this.currentTime, playing: this.playing && !this.waiting };
  }

  /** Karaoke was turned on or off, its slider moved, or the song is another one. */
  private applyKaraoke(): void {
    const { song } = this;
    const live = song && liveKaraoke(song.id);
    const { on, singer } = getKaraoke();
    const wanted = { on: song !== null && on === song.id, singer };
    const same = wanted.on === this.karaoke.on && wanted.singer === this.karaoke.singer;
    if (live === this.live && (!live || same)) return;
    const isNew = live !== this.live;
    this.live = live;
    this.karaoke = wanted;
    this.send({ type: "karaoke", id: live?.track.id ?? null, ...wanted });
    if (live && isNew) this.passOn(live);
  }

  /** Send what karaoke makes of the song on to the app, in order, once it knows of the song. */
  private passOn(live: Live): void {
    let sending = this.sending;
    const pass = (
      kind: IosSound["headers"]["kind"],
      from: number,
      shift: number,
      channels: readonly Int16Array[],
    ) => {
      const size = channels.reduce((sum, c) => sum + c.byteLength, 0);
      const body = new Uint8Array(size);
      let at = 0;
      for (const c of channels) {
        body.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), at);
        at += c.byteLength;
      }
      const headers = { song: live.track.id, kind, from: String(from), shift: String(shift) };
      sending = sending
        .then(() => (this.live === live ? this.sendSound({ body, headers }) : undefined))
        .catch((e: unknown) => console.error("Karaoke's sound didn't reach the app:", e));
    };
    live.player.onmessage = ({ data }: MessageEvent<FromWorkerToPlayer>) => {
      // The app keeps the music it has: a tape brings only more of the song.
      if (data.type === "tape") pass("tape", data.tape.from, data.shift, data.tape.song);
      else pass("music", data.from, 0, [data.left, data.right]);
    };
  }

  private moveTo(seconds: number): void {
    this.position = seconds;
    this.at = performance.now();
  }

  /** `track` is the song now, from `seconds`. */
  private become(track: Track, seconds: number): void {
    this.song = track;
    this.failed = false;
    this.length = track.durationMs > 0 ? track.durationMs / 1000 : Number.NaN;
    this.moveTo(seconds);
    this.applyKaraoke();
  }

  private send(command: IosCommand): void {
    const message = { seq: ++this.seq, command };
    this.sending = this.sending.then(() => this.invoke(message)).catch(() => {});
  }

  private sendSettings(): void {
    this.send({
      type: "settings",
      volume: this.silent ? 0 : this.level,
      crossfadeS: getSound().crossfadeS,
      sleep: getSleep(),
    });
  }

  private gainOf(track: Track): number {
    return getSound().normalize ? (this.gains.get(track.id) ?? 1) : 1;
  }

  private forApp(track: Track): IosSong {
    if (!this.gains.has(track.id))
      loudnessOf(track).then((db) => {
        if (db === null) return;
        this.gains.set(track.id, normalizationGain(db));
        this.send({ type: "gain", id: track.id, gain: this.gainOf(track) });
      });
    return {
      id: track.id,
      url: streamUrl(track.id),
      title: track.title,
      artist: track.artists.map((a) => a.name).join(", "),
      album: track.album?.name ?? "",
      artworkUrl: track.artworkUrl,
      gain: this.gainOf(track),
    };
  }

  private hear(event: IosEvent, onSkip: (back: boolean) => void): void {
    if (event.type === "skip") onSkip(event.back);
    else if (event.type === "slept") setSleep({ kind: "off" });
    else if (event.type === "ended") this.end(event.next);
    else this.follow(event);
  }

  /** The song is over. `nextId` is the song that plays now, if one followed by itself. */
  private end(nextId: string | null): void {
    const next = this.next?.id === nextId ? this.next : null;
    if (!next) {
      this.playing = false;
      this.waiting = false;
      if (this.length > 0) this.moveTo(this.length);
      this.emit("pause");
      this.emit("ended");
      return;
    }
    this.handedOff = next;
    // The queue moves on, and the player records the song as played to its end.
    this.emit("ended");
    this.become(next, 0);
    this.playing = true;
    this.waiting = true;
    this.emit("durationchange");
    this.emit("timeupdate");
  }

  /** The app's player changed: bring the page in step, with the events an audio element sends. */
  private follow(state: Extract<IosEvent, { type: "state" }>): void {
    // From before the page's last command, or of a song the page has left.
    if (state.seq < this.seq || !this.song || state.id !== this.song.id) return;
    const before = { playing: this.playing, waiting: this.waiting, length: this.length };
    this.playing = state.playing;
    this.waiting = state.waiting;
    this.moveTo(state.position);
    if (state.duration > 0) this.length = state.duration;
    if (this.length !== before.length) this.emit("durationchange");
    if (state.playing && !before.playing) this.emit("play");
    if (state.waiting && !before.waiting) this.emit("waiting");
    if (state.playing && !state.waiting && (before.waiting || !before.playing))
      this.emit("playing");
    if (state.failed && !this.failed) {
      this.failed = true;
      this.emit("error");
    } else if (!state.playing && before.playing) this.emit("pause");
    this.emit("timeupdate");
  }
}
