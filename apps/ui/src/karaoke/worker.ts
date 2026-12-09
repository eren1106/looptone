// Karaoke's worker: removes the vocals from a song on the graphics card (ONNX Runtime with WebGPU)
// and encodes the instrumental as an Ogg Opus file. It runs off the page's thread so the player
// stays smooth; the model stays loaded between songs.
import { KARAOKE_SAMPLE_RATE } from "@looptone/core";
import { MODEL_SHAPE, separate } from "@looptone/core/mdx";
import * as ort from "onnxruntime-web/webgpu";
import { granulesOf, OPUS_CONFIG, oggOpus, preSkipOf } from "./ogg";

export type ToWorker =
  | { type: "make"; id: string; model: string; left: Float32Array; right: Float32Array }
  | { type: "cancel"; id: string };

export type FromWorker =
  | { type: "progress"; id: string; percent: number }
  | { type: "done"; id: string; file: Blob }
  | { type: "failed"; id: string; reason: string };

// The page isn't cross-origin isolated, so ONNX Runtime can't use threads on the CPU side anyway.
ort.env.wasm.numThreads = 1;

const post = (message: FromWorker) => self.postMessage(message);
const cancelled = new Set<string>();
let session: { url: string; ready: Promise<ort.InferenceSession> } | null = null;

function sessionOf(url: string): Promise<ort.InferenceSession> {
  if (session?.url === url) return session.ready;
  const ready = (async () => {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Couldn't load the vocal remover.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    return ort.InferenceSession.create(bytes, { executionProviders: ["webgpu"] });
  })();
  session = { url, ready };
  ready.catch(() => {
    if (session?.ready === ready) session = null;
  });
  return ready;
}

/** The song as an Ogg Opus file, with the browser's own encoder. */
async function encode(left: Float32Array, right: Float32Array): Promise<Blob> {
  const packets: { data: Uint8Array; samples: number }[] = [];
  let description: Uint8Array | undefined;
  let failure: unknown = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({ data, samples: granulesOf(chunk.duration ?? 20_000) });
      const given = meta?.decoderConfig?.description;
      if (given && !description)
        description = ArrayBuffer.isView(given)
          ? new Uint8Array(given.buffer, given.byteOffset, given.byteLength)
          : new Uint8Array(given);
    },
    error: (e) => {
      failure = e;
    },
  });
  encoder.configure(OPUS_CONFIG);
  const step = KARAOKE_SAMPLE_RATE; // a second at a time
  for (let at = 0; at < left.length; at += step) {
    const frames = Math.min(step, left.length - at);
    const planes = new Float32Array(frames * 2);
    planes.set(left.subarray(at, at + frames));
    planes.set(right.subarray(at, at + frames), frames);
    const audio = new AudioData({
      format: "f32-planar",
      sampleRate: KARAOKE_SAMPLE_RATE,
      numberOfFrames: frames,
      numberOfChannels: 2,
      timestamp: Math.round((at * 1e6) / KARAOKE_SAMPLE_RATE),
      data: planes,
    });
    encoder.encode(audio);
    audio.close();
  }
  await encoder.flush();
  encoder.close();
  if (failure) throw failure;
  return oggOpus(packets, {
    channels: 2,
    preSkip: preSkipOf(description),
    inputRate: KARAOKE_SAMPLE_RATE,
    length: granulesOf((left.length * 1e6) / KARAOKE_SAMPLE_RATE),
  });
}

class Cancelled extends Error {}

async function make(message: Extract<ToWorker, { type: "make" }>): Promise<void> {
  const { id } = message;
  try {
    const model = await sessionOf(message.model);
    const run = async (spectrogram: Float32Array) => {
      const out = await model.run({
        input: new ort.Tensor("float32", spectrogram, [...MODEL_SHAPE]),
      });
      return out.output?.data as Float32Array;
    };
    const [left, right] = await separate(message.left, message.right, run, (done, total) => {
      if (cancelled.has(id)) throw new Cancelled();
      // Encoding takes the last few percent.
      post({ type: "progress", id, percent: Math.floor((done / total) * 95) });
    });
    post({ type: "done", id, file: await encode(left, right) });
  } catch (e) {
    if (e instanceof Cancelled) return;
    post({ type: "failed", id, reason: (e as Error).message || String(e) });
  } finally {
    cancelled.delete(id);
  }
}

self.addEventListener("message", (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "cancel") cancelled.add(message.id);
  else void make(message);
});
