// Karaoke's worker: takes the singer out of a song on the graphics card (ONNX Runtime with WebGPU),
// or on the processor (WebAssembly) where there is none to use. It does so a chunk at a time from
// the spot being heard, and sends each to the player as it is made. Once the whole song is made it
// is encoded as an Ogg Opus file, to keep. It runs off the page's thread so the page stays smooth;
// the model stays loaded between songs.
import { KARAOKE_SAMPLE_RATE, type KaraokeVoices } from "@looptone/core";
import {
  createSeparation,
  type Separation,
  STEP,
  type Stretch,
  WIDE_STEP,
} from "@looptone/core/mdx";
import * as ort from "onnxruntime-web/webgpu";
import { granulesOf, OPUS_CONFIG, oggOpus, preSkipOf } from "./ogg";
import type { FromWorkerToPlayer } from "./player.worklet";
import { newTape, record, toInt16 } from "./tape";

/** One song at a time: opening the next closes the last. Samples are the model's. */
export type ToWorker =
  /**
   * Take `voices` out with the model at `model`. `player` leads to the audio worklet. `save` asks
   * for the finished song as a file. A worker keeps to the `engine` of its first song.
   */
  | {
      type: "open";
      id: number;
      voices: KaraokeVoices;
      model: string;
      engine: Engine;
      player: MessagePort;
      save: boolean;
    }
  /** The song, or the part of it that is here so far. */
  | { type: "sound"; id: number; sound: Stretch; whole: boolean }
  /**
   * The song was heard at sample `at`, or stood there, when the clock showed `time`. Make what
   * starts within `reach` of it.
   */
  | { type: "make"; id: number; at: number; time: number; playing: boolean; reach: number }
  | { type: "close"; id: number };

/** What the model runs on. */
export type Engine = "graphics card" | "processor";

export type FromWorker =
  /** From second `from` on the song plays without its singer: null when it ends before that. */
  | { type: "plan"; id: number; from: number | null }
  /** The instrumental can play from sample `from` up to `to`. */
  | { type: "made"; id: number; from: number; to: number }
  | { type: "done"; id: number; file: Blob }
  /** `engine` is set when that is what let it down, and not the song or the model's download. */
  | { type: "failed"; id: number; reason: string; engine?: Engine };

/**
 * How many threads the processor works with: half of what it has, which is one for each core on
 * most computers, and more hardly helps. Threads need memory they share, which a browser only
 * gives to a page that is cross-origin isolated: the servers ask for that (COOP and COEP).
 */
const threads = () =>
  self.crossOriginIsolated
    ? Math.min(8, Math.max(1, Math.ceil(navigator.hardwareConcurrency / 2)))
    : 1;

const post = (message: FromWorker) => self.postMessage(message);

class EngineFailure extends Error {}

/** `work` for the engine: what goes wrong in it is the engine's failure. */
const onEngine = <T>(work: Promise<T>): Promise<T> =>
  work.catch((e: unknown) => {
    throw new EngineFailure((e as Error).message || String(e));
  });

let session: { url: string; ready: Promise<ort.InferenceSession> } | null = null;
/** Ends when the model isn't working on a chunk, whichever song that is for. */
let atRest: Promise<unknown> = Promise.resolve();

/** The model at `url`, loaded. Only one is kept: each fills over a gigabyte of memory. */
function sessionOf(url: string, engine: Engine): Promise<ort.InferenceSession> {
  if (session?.url === url) return session.ready;
  const last = session?.ready;
  if (last) atRest = atRest.then(() => last).then((model) => model.release());
  // Another model takes another time.
  pace = null;
  const onProcessor = engine === "processor";
  // The graphics card needs no threads here.
  ort.env.wasm.numThreads = onProcessor ? threads() : 1;
  const before = atRest.catch(() => {});
  const ready = (async () => {
    await before;
    const response = await fetch(url);
    if (!response.ok) throw new Error("Couldn't load the vocal remover.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    const executionProviders = [onProcessor ? "wasm" : "webgpu"];
    return onEngine(ort.InferenceSession.create(bytes, { executionProviders }));
  })();
  session = { url, ready };
  ready.catch(() => {
    if (session?.ready === ready) session = null;
  });
  return ready;
}

/** The instrumental, `length` samples of it, as an Ogg Opus file, with the browser's own encoder. */
async function encode({ blended }: Separation, length: number): Promise<Blob> {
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
  for (let at = 0; at < length; at += step) {
    const frames = Math.min(step, length - at);
    const { left, right } = blended(at, at + frames);
    const planes = new Float32Array(frames * 2);
    planes.set(left);
    planes.set(right, frames);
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
    length: granulesOf((length * 1e6) / KARAOKE_SAMPLE_RATE),
  });
}

type Job = {
  id: number;
  engine: Engine;
  player: MessagePort;
  save: boolean;
  separation: Separation;
  length: number | null;
  /** What the page last asked for, and when. */
  at: number;
  time: number;
  playing: boolean;
  reach: number;
  /** Wakes the job when it waits for sound, or for something to make. */
  wake: () => void;
};
let job: Job | null = null;

const toPlayer = (to: Job, message: FromWorkerToPlayer, moved: Transferable[]) =>
  to.player.postMessage(message, moved);

function hear(to: Job, sound: Stretch, whole: boolean): void {
  const shift = to.separation.hear(sound, whole);
  if (whole) to.length = sound.left.length;
  const tape = newTape(sound.from, sound.left, sound.right);
  for (const { from, left, right } of to.separation.playable())
    record(tape, from, toInt16(left), toInt16(right));
  toPlayer(to, { type: "tape", tape, shift }, [
    ...tape.song.map((c) => c.buffer),
    ...tape.music.map((c) => c.buffer),
    tape.ready.buffer,
  ]);
}

/** A guess at how long a chunk takes on a graphics card, until one is made. */
const FIRST_PACE_MS = 700;
/** Plans count on chunks that take this much longer than the last ones did. */
const CARE = 1.15;
/** How long a chunk takes, in ms, or null while that isn't known. Kept between songs. */
let pace: number | null = null;

/** Lets the messages that came in while a chunk was made be heard first. */
const breathe = () => new Promise((resolve) => setTimeout(resolve));

/** Make the job's song, chunk after chunk, until it is done or another takes its place. */
async function work(own: Job, model: string): Promise<void> {
  const { separation, engine } = own;
  const session = await sessionOf(model, engine);
  if (engine === "graphics card") pace ??= FIRST_PACE_MS;
  let ahead: { chunk: number; drawn: Float32Array } | null = null;
  let planned: number | null | undefined;

  /** The chunk to make now, or the one after that when `besides` is on its way. */
  const pick = (besides?: number): number | null => {
    if (own.reach === 0) return null;
    if (engine === "processor") {
      // Making a song takes minutes, so it starts once karaoke is on and all of the song is here.
      if (own.length === null || own.reach < Number.POSITIVE_INFINITY) return null;
      // The song's last chunk shows how fast this computer is: nobody waits for that one.
      if (pace === null) return besides === undefined ? separation.last : null;
    }
    const takes = (pace ?? FIRST_PACE_MS) * CARE;
    const passed = own.playing ? Date.now() - own.time + (besides === undefined ? 0 : takes) : 0;
    const samples = (ms: number) => (ms * KARAOKE_SAMPLE_RATE) / 1000;
    const listening = {
      at: own.at + samples(passed),
      playing: own.playing,
      pace: samples(takes),
    };
    if (besides === undefined && own.length !== null) {
      const from = separation.clearFrom(listening);
      if (from !== planned) {
        planned = from;
        const seconds = from === null ? null : from / KARAOKE_SAMPLE_RATE;
        post({ type: "plan", id: own.id, from: seconds });
      }
    }
    return separation.next(listening, own.reach, besides);
  };

  while (job === own) {
    const chunk = pick();
    if (chunk === null) {
      if (separation.done) break;
      await new Promise<void>((resolve) => {
        own.wake = resolve;
      });
      continue;
    }
    const started = performance.now();
    const drawn = ahead?.chunk === chunk ? ahead.drawn : separation.draw(chunk);
    const input = new ort.Tensor("float32", drawn, [...separation.shape]);
    const answer = onEngine(session.run({ input }));
    atRest = answer.catch(() => {});
    // The next chunk's picture is drawn while the graphics card works on this one.
    const after = engine === "graphics card" ? pick(chunk) : null;
    ahead = after === null ? null : { chunk: after, drawn: separation.draw(after) };
    const { output } = await answer;
    if (job !== own) return;
    const { from, left, right } = separation.keep(chunk, output?.data as Float32Array);
    const to = from + left.length;
    const sound = [toInt16(left), toInt16(right)] as const;
    toPlayer(own, { type: "music", from, left: sound[0], right: sound[1] }, [
      sound[0].buffer,
      sound[1].buffer,
    ]);
    post({ type: "made", id: own.id, from, to });
    const took = performance.now() - started;
    pace = pace === null ? took : (pace + took) / 2;
    await breathe();
  }
  if (job !== own) return;
  // The player has its own copy of the song, so this one's space can go.
  if (own.save && own.length !== null) {
    const file = await encode(separation, own.length);
    if (job === own) post({ type: "done", id: own.id, file });
  }
  if (job === own) job = null;
}

self.addEventListener("message", ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === "open") {
    job?.wake();
    const { id, voices, engine, player, save } = data;
    const own: Job = {
      id,
      engine,
      player,
      save,
      separation: createSeparation(voices, engine === "processor" ? WIDE_STEP : STEP),
      length: null,
      at: 0,
      time: 0,
      playing: false,
      reach: 0,
      wake: () => {},
    };
    job = own;
    work(own, data.model).catch((e: unknown) => {
      if (job !== own) return;
      job = null;
      const reason = (e as Error).message || String(e);
      post({ type: "failed", id, reason, ...(e instanceof EngineFailure && { engine }) });
    });
    return;
  }
  if (!job || job.id !== data.id) return;
  const { wake } = job;
  if (data.type === "sound") hear(job, data.sound, data.whole);
  else if (data.type === "make") {
    job.at = data.at;
    job.time = data.time;
    job.playing = data.playing;
    job.reach = data.reach;
  } else job = null;
  wake();
});
