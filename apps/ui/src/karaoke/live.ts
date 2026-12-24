// Karaoke for one song, live: the singer is taken out from the spot being heard on, while the song
// plays. The page reads the song's sound here (a worker can't decode audio), karaoke's worker takes
// the singer out, and the audio worklet plays what the worker makes (player.worklet.ts).
import { KARAOKE_SAMPLE_RATE, type Track } from "@looptone/core";
import { karaokeModelUrl, streamUrl } from "../api";
import { OPUS_CONFIG } from "./ogg";
import { readSong } from "./song";
import type { FromWorker, ToWorker } from "./worker";

type Gpu = { requestAdapter(): Promise<unknown> };

/** Null when this browser can take singers out, else why it can't. */
export async function karaokeUnsupported(): Promise<string | null> {
  const gpu = (navigator as Navigator & { gpu?: Gpu }).gpu;
  const adapter = await gpu?.requestAdapter().catch(() => null);
  if (!adapter) return "This browser can't use the graphics card, which karaoke needs.";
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

let worker: Worker | null = null;
let idle = 0;
let lastId = 0;
let listening: Live | null = null;

function workerOf(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  worker.addEventListener("message", ({ data }: MessageEvent<FromWorker>) => {
    if (listening?.id === data.id) listening.hear(data);
  });
  return worker;
}

const tell = (message: ToWorker, moved: Transferable[] = []) =>
  workerOf().postMessage(message, moved);

/** Where a song is being heard. */
export type Spot = { seconds: number; playing: boolean };
/** How much to make: nothing, enough to start at once, or the whole song. */
export type Effort = "none" | "ready" | "all";

type Listener = {
  /** More of the song can play without its singer. */
  onMade: () => void;
  /** The whole instrumental, to keep. Only when asked for. */
  onFile: (file: Blob) => void;
  onFailed: (reason: string) => void;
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

  constructor(
    readonly track: Track,
    private spot: Spot,
    /** The song's length in seconds. */
    seconds: number,
    save: boolean,
    private readonly listener: Listener,
  ) {
    const { port1, port2 } = new MessageChannel();
    this.player = port1;
    listening = this;
    window.clearTimeout(idle);
    tell({ type: "open", id: this.id, model: karaokeModelUrl, player: port2, save }, [port2]);
    if (seconds > MAX_SECONDS) {
      queueMicrotask(() => listener.onFailed("This song is too long for karaoke."));
      return;
    }
    readSong(streamUrl(track.id), spot.seconds, seconds, this.stop.signal, (sound, whole) => {
      this.song = [sound.from, sound.from + sound.left.length];
      tell({ type: "sound", id: this.id, sound, whole }, [sound.left.buffer, sound.right.buffer]);
      this.listener.onMade();
    }).catch((e: unknown) => {
      if (!this.stop.signal.aborted) listener.onFailed((e as Error).message);
    });
  }

  hear(message: FromWorker): void {
    if (message.type === "made") {
      this.made.push([message.from, message.to]);
      this.listener.onMade();
    } else if (message.type === "done") this.listener.onFile(message.file);
    else this.listener.onFailed(message.reason);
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
  }

  make(effort: Effort): void {
    if (effort === this.effort) return;
    this.effort = effort;
    this.ask();
  }

  private ask(): void {
    const reach = { none: 0, ready: READY_SAMPLES, all: Number.POSITIVE_INFINITY }[this.effort];
    const { seconds, playing } = this.spot;
    tell({ type: "make", id: this.id, at: seconds * KARAOKE_SAMPLE_RATE, playing, reach });
  }

  close(): void {
    this.stop.abort();
    tell({ type: "close", id: this.id });
    if (listening !== this) return;
    listening = null;
    window.clearTimeout(idle);
    idle = window.setTimeout(() => {
      worker?.terminate();
      worker = null;
    }, IDLE_MS);
  }
}
