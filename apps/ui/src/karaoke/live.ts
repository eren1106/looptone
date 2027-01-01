// Karaoke for one song, live: the singer is taken out from the spot being heard on, while the song
// plays. The page reads the song's sound here (a worker can't decode audio), karaoke's worker takes
// the singer out, and the audio worklet plays what the worker makes (player.worklet.ts).
import { KARAOKE_SAMPLE_RATE, type KaraokeVoices, type Track } from "@looptone/core";
import type { Stretch } from "@looptone/core/mdx";
import { karaokeModelUrl, streamUrl } from "../api";
import { savesKaraoke } from "../platform";
import { OPUS_CONFIG } from "./ogg";
import { readSong } from "./song";
import type { Engine, FromWorker, ToWorker } from "./worker";

type Adapter = { info?: { isFallbackAdapter?: boolean } };
type Gpu = { requestAdapter(): Promise<Adapter | null> };

/** The graphics card, or the processor where the browser can't use one. */
export async function karaokeEngine(): Promise<Engine> {
  const gpu = (navigator as Navigator & { gpu?: Gpu }).gpu;
  const adapter = await gpu?.requestAdapter().catch(() => null);
  // A fallback adapter is a graphics card played by the processor: slower than using it directly.
  return adapter && !adapter.info?.isFallbackAdapter ? "graphics card" : "processor";
}

/** Null when this browser can take singers out, else why it can't. */
export async function karaokeUnsupported(): Promise<string | null> {
  if (!savesKaraoke) return null;
  if (typeof AudioEncoder === "undefined") return "This browser can't save karaoke songs.";
  const { supported } = await AudioEncoder.isConfigSupported(OPUS_CONFIG).catch(() => ({
    supported: false,
  }));
  return supported ? null : "This browser can't save karaoke songs.";
}

/** A song this long fills over a gigabyte of memory while it is made. */
const MAX_SECONDS = 20 * 60;
/** Getting ready for a click makes this much, a few seconds of music. */
const READY_SAMPLES = 5 * KARAOKE_SAMPLE_RATE;
/** The instrumental must go on for this long after a spot for the song to play from there. */
const COVER_S = 0.5;
/** The model leaves the graphics card and the memory after this long without a song. */
const IDLE_MS = 5 * 60 * 1000;

/** A worker keeps to the engine of its first song, so another engine needs another worker. */
let worker: { readonly engine: Engine; readonly port: Worker } | null = null;
let idle = 0;
let lastId = 0;
let listening: Live | null = null;

function startWorker(engine: Engine): void {
  if (worker?.engine === engine) return;
  endWorker();
  const port = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  port.addEventListener("message", ({ data }: MessageEvent<FromWorker>) => {
    if (listening?.id === data.id) listening.hear(data);
  });
  worker = { engine, port };
}

function endWorker(): void {
  worker?.port.terminate();
  worker = null;
}

const tell = (message: ToWorker, moved: Transferable[] = []) =>
  worker?.port.postMessage(message, moved);

/** Where a song is being heard. */
export type Spot = { seconds: number; playing: boolean };
/** How much to make: nothing, enough to start at once, or the whole song. */
export type Effort = "none" | "ready" | "all";

type Listener = {
  /** More of the song can play without its singer, or it got to where it can, or the plan changed. */
  onChange: () => void;
  /** The whole instrumental, to keep. Only when asked for. */
  onFile: (file: Blob) => void;
  /** `engine` is set when that is what let it down: another may still do it. */
  onFailed: (reason: string, engine?: Engine) => void;
};

export class Live {
  readonly id = ++lastId;
  /** For the audio worklet, which gets the sound through it. */
  readonly player: MessagePort;
  private readonly stop = new AbortController();
  /** The parts of the song that are here, and of its instrumental, in samples. */
  private song: readonly [number, number] = [0, 0];
  private readonly made: (readonly [number, number])[] = [];
  private effort: Effort = "none";
  /** The song plays without its singer where it is heard now. */
  private clear = false;
  /**
   * The second from which on it plays without its singer, or null when it ends before that. Not
   * known until all of the song is here.
   */
  clearFrom: number | null | undefined;

  constructor(
    readonly track: Track,
    /** The voices to take out. */
    readonly voices: KaraokeVoices,
    engine: Engine,
    private spot: Spot,
    /** The song's length in seconds. */
    private readonly seconds: number,
    save: boolean,
    private readonly listener: Listener,
  ) {
    const { port1, port2 } = new MessageChannel();
    this.player = port1;
    listening = this;
    window.clearTimeout(idle);
    const { id } = this;
    const model = karaokeModelUrl(voices);
    startWorker(engine);
    tell({ type: "open", id, voices, model, engine, player: port2, save }, [port2]);
    if (seconds > MAX_SECONDS) {
      queueMicrotask(() => listener.onFailed("This song is too long for karaoke."));
      return;
    }
    const hear = (sound: Stretch, whole: boolean) => {
      this.song = [sound.from, sound.from + sound.left.length];
      tell({ type: "sound", id: this.id, sound, whole }, [sound.left.buffer, sound.right.buffer]);
      this.listener.onChange();
    };
    const url = streamUrl(track.id);
    readSong(url, voices, spot.seconds, seconds, this.stop.signal, hear).catch((e: unknown) => {
      if (!this.stop.signal.aborted) listener.onFailed((e as Error).message);
    });
  }

  hear(message: FromWorker): void {
    if (message.type === "made") {
      this.made.push([message.from, message.to]);
      this.listener.onChange();
    } else if (message.type === "plan") {
      this.clearFrom = message.from;
      this.listener.onChange();
    } else if (message.type === "done") this.listener.onFile(message.file);
    else {
      if (message.engine) endWorker();
      this.listener.onFailed(message.reason, message.engine);
    }
  }

  /** Most of the song was heard. */
  get heard(): boolean {
    return this.spot.seconds > this.seconds / 2;
  }

  /** The song can play from memory at `seconds`. */
  has(seconds: number): boolean {
    const at = seconds * KARAOKE_SAMPLE_RATE;
    return at >= this.song[0] && at < this.song[1];
  }

  /** The song can play without its singer at `seconds` and for a moment after. */
  covers(seconds: number): boolean {
    const from = seconds * KARAOKE_SAMPLE_RATE;
    const to = Math.min(from + COVER_S * KARAOKE_SAMPLE_RATE, this.song[1] - 1);
    const covered = (at: number) => this.made.some(([a, b]) => at >= a && at < b);
    return this.has(seconds) && covered(from) && covered(to);
  }

  /** The song is heard here now: what comes next is made first. */
  follow(spot: Spot): void {
    this.spot = spot;
    this.ask();
    const clear = this.covers(spot.seconds);
    if (clear === this.clear) return;
    this.clear = clear;
    this.listener.onChange();
  }

  make(effort: Effort): void {
    if (effort === this.effort) return;
    this.effort = effort;
    this.ask();
  }

  private ask(): void {
    const reach = { none: 0, ready: READY_SAMPLES, all: Number.POSITIVE_INFINITY }[this.effort];
    const { seconds, playing } = this.spot;
    const at = seconds * KARAOKE_SAMPLE_RATE;
    tell({ type: "make", id: this.id, at, time: Date.now(), playing, reach });
  }

  close(): void {
    this.stop.abort();
    tell({ type: "close", id: this.id });
    if (listening !== this) return;
    listening = null;
    window.clearTimeout(idle);
    idle = window.setTimeout(endWorker, IDLE_MS);
  }
}
