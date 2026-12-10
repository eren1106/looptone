// Vocal removal with an MDX-Net model, the steps audio-separator takes around the model, without
// Python: the song is cut into overlapping chunks, each chunk becomes a spectrogram, the model
// turns the spectrogram into the instrumental's, and the chunks are turned back into sound and
// blended where they overlap. The settings are those of UVR-MDX-NET-Inst_HQ_4 (audio-separator's
// mdx_model_data.json) with audio-separator's defaults: 256-frame segments, a quarter overlap.
import { createFft } from "./fft";

const N_FFT = 5120;
const HOP = 1024;
/** The frequency bins the model sees: all but the top one. */
const DIM_F = 2560;
/** Spectrogram frames per chunk. */
const DIM_T = 256;
/** Peaks above this are turned down before the model, as audio-separator does. */
const MAX_PEAK = 0.9;
const OVERLAP = 0.25;

const TRIM = N_FFT / 2;
const CHUNK = HOP * (DIM_T - 1);
const GEN = CHUNK - 2 * TRIM;
const STEP = Math.floor((1 - OVERLAP) * CHUNK);
/** The model's input and output: [batch 1, L re, L im, R re, R im][DIM_F bins][DIM_T frames]. */
export const MODEL_SHAPE = [1, 4, DIM_F, DIM_T] as const;
const PLANE = DIM_F * DIM_T;

/** Runs the model on one chunk's spectrogram, MODEL_SHAPE long, and gives back the instrumental's. */
export type Model = (spectrogram: Float32Array) => Promise<Float32Array>;

/** A periodic Hann window, as torch.hann_window. */
const hann = Float64Array.from(
  { length: N_FFT },
  (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT),
);

/** numpy.hanning: symmetric, zero at both ends. Blends overlapping chunks. */
function blendWindow(length: number): Float64Array {
  if (length === 1) return Float64Array.of(1);
  return Float64Array.from(
    { length },
    (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (length - 1)),
  );
}

/** How much the inverse STFT's overlapping windows add up to at each sample, to divide out. */
const envelope = (() => {
  const env = new Float64Array(N_FFT + HOP * (DIM_T - 1));
  for (let t = 0; t < DIM_T; t++)
    for (let n = 0; n < N_FFT; n++) {
      const at = t * HOP + n;
      env[at] = (env[at] as number) + (hann[n] as number) ** 2;
    }
  return env;
})();

const fft = createFft(N_FFT);
const re = new Float64Array(N_FFT);
const im = new Float64Array(N_FFT);

/** A sample of a chunk, mirrored at both ends as torch.stft(center=True) pads it. */
const mirrored = (x: Float32Array, i: number) =>
  x[i < 0 ? -i : i >= x.length ? 2 * x.length - 2 - i : i] as number;

/**
 * The spectrogram of a stereo chunk, CHUNK samples per channel. Both channels go through one
 * complex FFT, left as the real part and right as the imaginary, and are pulled apart after.
 */
function spectrogram(left: Float32Array, right: Float32Array): Float32Array {
  const out = new Float32Array(4 * PLANE);
  for (let t = 0; t < DIM_T; t++) {
    const from = t * HOP - TRIM;
    for (let n = 0; n < N_FFT; n++) {
      const w = hann[n] as number;
      re[n] = mirrored(left, from + n) * w;
      im[n] = mirrored(right, from + n) * w;
    }
    fft.forward(re, im);
    // audio-separator zeroes the three lowest bins.
    for (let f = 3; f < DIM_F; f++) {
      const g = f === 0 ? 0 : N_FFT - f;
      const zr = re[f] as number;
      const zi = im[f] as number;
      const cr = re[g] as number;
      const ci = im[g] as number;
      const at = f * DIM_T + t;
      out[at] = (zr + cr) / 2; // left, real
      out[PLANE + at] = (zi - ci) / 2; // left, imaginary
      out[2 * PLANE + at] = (zi + ci) / 2; // right, real
      out[3 * PLANE + at] = (cr - zr) / 2; // right, imaginary
    }
  }
  return out;
}

/** The sound of a model output, CHUNK samples per channel: torch.istft(center=True). */
function sound(spec: Float32Array): [Float64Array, Float64Array] {
  const length = N_FFT + HOP * (DIM_T - 1);
  const left = new Float64Array(length);
  const right = new Float64Array(length);
  for (let t = 0; t < DIM_T; t++) {
    re.fill(0);
    im.fill(0);
    for (let f = 0; f < DIM_F; f++) {
      const at = f * DIM_T + t;
      const lr = spec[at] as number;
      // A real signal's lowest bin has no imaginary part: the inverse ignores it.
      const li = f === 0 ? 0 : (spec[PLANE + at] as number);
      const rr = spec[2 * PLANE + at] as number;
      const ri = f === 0 ? 0 : (spec[3 * PLANE + at] as number);
      re[f] = lr - ri;
      im[f] = li + rr;
      if (f > 0) {
        re[N_FFT - f] = lr + ri;
        im[N_FFT - f] = rr - li;
      }
    }
    fft.inverse(re, im);
    for (let n = 0; n < N_FFT; n++) {
      const w = hann[n] as number;
      left[t * HOP + n] = (left[t * HOP + n] as number) + (re[n] as number) * w;
      right[t * HOP + n] = (right[t * HOP + n] as number) + (im[n] as number) * w;
    }
  }
  const outL = new Float64Array(CHUNK);
  const outR = new Float64Array(CHUNK);
  for (let i = 0; i < CHUNK; i++) {
    const e = envelope[i + TRIM] as number;
    outL[i] = (left[i + TRIM] as number) / e;
    outR[i] = (right[i + TRIM] as number) / e;
  }
  return [outL, outR];
}

/** How many chunks a song of `samples` samples is cut into: for progress. */
export function chunksOf(samples: number): number {
  const pad = GEN + TRIM - (samples % GEN);
  return Math.ceil((TRIM + samples + pad) / STEP);
}

/**
 * The instrumental of a stereo song at KARAOKE_SAMPLE_RATE (karaoke.ts). `onChunk` hears how many chunks are done.
 * The result is as loud as the song: the model hears it turned down to MAX_PEAK, and its answer
 * is turned back up.
 */
export async function separate(
  left: Float32Array,
  right: Float32Array,
  model: Model,
  onChunk?: (done: number, total: number) => void,
): Promise<[Float32Array, Float32Array]> {
  const n = left.length;
  let peak = 0;
  for (let i = 0; i < n; i++)
    peak = Math.max(peak, Math.abs(left[i] as number), Math.abs(right[i] as number));
  const gain = peak > MAX_PEAK ? MAX_PEAK / peak : 1;

  // Silence before the song and after it, so that every sample is in the middle of some chunk.
  const pad = GEN + TRIM - (n % GEN);
  const total = TRIM + n + pad;
  const mixL = new Float32Array(total);
  const mixR = new Float32Array(total);
  for (let i = 0; i < n; i++) {
    mixL[TRIM + i] = (left[i] as number) * gain;
    mixR[TRIM + i] = (right[i] as number) * gain;
  }

  const sumL = new Float64Array(total);
  const sumR = new Float64Array(total);
  const weight = new Float64Array(total);
  const chunks = chunksOf(n);
  const partL = new Float32Array(CHUNK);
  const partR = new Float32Array(CHUNK);
  let done = 0;
  for (let start = 0; start < total; start += STEP) {
    const end = Math.min(start + CHUNK, total);
    partL.fill(0);
    partR.fill(0);
    partL.set(mixL.subarray(start, end));
    partR.set(mixR.subarray(start, end));
    const [outL, outR] = sound(await model(spectrogram(partL, partR)));
    const window = blendWindow(end - start);
    for (let i = 0; i < end - start; i++) {
      const w = window[i] as number;
      sumL[start + i] = (sumL[start + i] as number) + (outL[i] as number) * w;
      sumR[start + i] = (sumR[start + i] as number) + (outR[i] as number) * w;
      weight[start + i] = (weight[start + i] as number) + w;
    }
    onChunk?.(++done, chunks);
  }

  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const w = weight[TRIM + i] as number;
    if (w === 0) continue;
    outL[i] = (sumL[TRIM + i] as number) / w / gain;
    outR[i] = (sumR[TRIM + i] as number) / w / gain;
  }
  return [outL, outR];
}
