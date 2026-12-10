// Makes a song's instrumental in this page: fetches and decodes the song here (a worker can't
// decode audio), hands the sound to karaoke's worker, and sends the finished file to the server.
import { KARAOKE_SAMPLE_RATE, type KaraokeSetup, type Track, type TrackId } from "@looptone/core";
import { karaokeModelUrl, putKaraokeSong, streamUrl } from "../api";
import { OPUS_CONFIG } from "./ogg";
import type { FromWorker, ToWorker } from "./worker";

type Gpu = { requestAdapter(): Promise<unknown> };

/** Null when this browser can make karaoke songs, else why it can't. */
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

let worker: Worker | null = null;
const listeners = new Set<(message: FromWorker) => void>();

function workerOf(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.addEventListener("message", (event: MessageEvent<FromWorker>) => {
      for (const listener of listeners) listener(event.data);
    });
  }
  return worker;
}

const tell = (message: ToWorker, transfer: Transferable[] = []) =>
  workerOf().postMessage(message, transfer);

async function decode(id: TrackId, signal: AbortSignal): Promise<[Float32Array, Float32Array]> {
  const response = await fetch(streamUrl(id), { signal });
  if (!response.ok) throw new Error("Couldn't load the song.");
  const bytes = await response.arrayBuffer();
  // Decoding in a context at the model's rate converts the song to that rate.
  const audio = await new OfflineAudioContext(2, 1, KARAOKE_SAMPLE_RATE)
    .decodeAudioData(bytes)
    .catch(() => {
      throw new Error("Couldn't read the song's audio.");
    });
  const left = audio.getChannelData(0).slice();
  const right = audio.getChannelData(Math.min(1, audio.numberOfChannels - 1)).slice();
  return [left, right];
}

/**
 * Make the song's instrumental and keep it on the server, with `track` so that Settings can name
 * it. `onProgress` hears the percent done. Aborting stops it; the promise then rejects with the
 * signal's reason.
 */
export async function makeInstrumental(
  id: TrackId,
  track: Track | null,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
): Promise<KaraokeSetup> {
  const [left, right] = await decode(id, signal);
  signal.throwIfAborted();
  const file = await new Promise<Blob>((resolve, reject) => {
    const listen = (message: FromWorker) => {
      if (message.id !== id) return;
      if (message.type === "progress") onProgress(message.percent);
      else {
        finish();
        if (message.type === "done") resolve(message.file);
        else reject(new Error(message.reason));
      }
    };
    const stop = () => {
      tell({ type: "cancel", id });
      finish();
      reject(signal.reason);
    };
    const finish = () => {
      listeners.delete(listen);
      signal.removeEventListener("abort", stop);
    };
    listeners.add(listen);
    signal.addEventListener("abort", stop, { once: true });
    tell({ type: "make", id, model: karaokeModelUrl, left, right }, [left.buffer, right.buffer]);
  });
  onProgress(99);
  return putKaraokeSong(id, track, file);
}
