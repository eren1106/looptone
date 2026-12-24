// Vocal removal with an MDX-Net model, the steps audio-separator takes around the model, without
// Python: the song is cut into overlapping chunks, each chunk becomes a spectrogram, the model
// turns the spectrogram into the instrumental's, and the chunks are turned back into sound and
// blended where they overlap. The settings are those of the models in karaoke.ts (audio-separator's
// mdx_model_data.json) with audio-separator's defaults: 256-frame segments, a quarter overlap.
//
// Chunks are made in any order, so a song can play without its singer from the spot being heard
// while the rest of it is still being made.
import { createFft } from "./fft";
import type { KaraokeVoices } from "./karaoke";

const N_FFT = 5120;
const HOP = 1024;
/** What sets the models apart. */
const MODELS: Readonly<Record<KaraokeVoices, { bins: number; level: number }>> = {
  /** Sees all frequency bins but the top one. */
  all: { bins: 2560, level: 1 },
  /** Sees them up to 17.6 kHz, and answers a little too quietly. */
  lead: { bins: 2048, level: 1.065 },
};
/** Spectrogram frames per chunk. */
const DIM_T = 256;
/** Peaks above this are turned down before the model, as audio-separator does. */
const MAX_PEAK = 0.9;
const OVERLAP = 0.25;

const TRIM = N_FFT / 2;
const CHUNK = HOP * (DIM_T - 1);
const GEN = CHUNK - 2 * TRIM;
/** From one chunk to the next, in samples. */
export const STEP = Math.floor((1 - OVERLAP) * CHUNK);
/**
 * The widest step: chunks overlap only where their edges are poor. A song takes a quarter less work
 * this way, for seams that are blended over a tenth of a second instead of a second and a half.
 */
export const WIDE_STEP = GEN;

/** A periodic Hann window, as torch.hann_window. */
const hann = Float64Array.from(
  { length: N_FFT },
  (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT),
);

const blendWindows = new Map<number, Float64Array>();

/** numpy.hanning: symmetric, zero at both ends. Blends overlapping chunks. */
function blendWindow(length: number): Float64Array {
  const known = blendWindows.get(length);
  if (known) return known;
  const window = Float64Array.from({ length }, (_, n) =>
    length === 1 ? 1 : 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (length - 1)),
  );
  // Every chunk is CHUNK long but a song's last ones, so only that window is worth keeping.
  if (length === CHUNK) blendWindows.set(length, window);
  return window;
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
 * The spectrogram of a stereo chunk, CHUNK samples per channel: left real, left imaginary, right
 * real, right imaginary, each `bins` by DIM_T. Both channels go through one complex FFT, left as the
 * real part and right as the imaginary, and are pulled apart after.
 */
function spectrogram(left: Float32Array, right: Float32Array, bins: number): Float32Array {
  const plane = bins * DIM_T;
  const out = new Float32Array(4 * plane);
  for (let t = 0; t < DIM_T; t++) {
    const from = t * HOP - TRIM;
    for (let n = 0; n < N_FFT; n++) {
      const w = hann[n] as number;
      re[n] = mirrored(left, from + n) * w;
      im[n] = mirrored(right, from + n) * w;
    }
    fft.forward(re, im);
    // audio-separator zeroes the three lowest bins.
    for (let f = 3; f < bins; f++) {
      const g = f === 0 ? 0 : N_FFT - f;
      const zr = re[f] as number;
      const zi = im[f] as number;
      const cr = re[g] as number;
      const ci = im[g] as number;
      const at = f * DIM_T + t;
      out[at] = (zr + cr) / 2; // left, real
      out[plane + at] = (zi - ci) / 2; // left, imaginary
      out[2 * plane + at] = (zi + ci) / 2; // right, real
      out[3 * plane + at] = (cr - zr) / 2; // right, imaginary
    }
  }
  return out;
}

/** The sound of a model output times `scale`, CHUNK samples per channel: torch.istft(center=True). */
function sound(spec: Float32Array, scale: number): [Float32Array, Float32Array] {
  const plane = spec.length / 4;
  const bins = plane / DIM_T;
  const length = N_FFT + HOP * (DIM_T - 1);
  const left = new Float64Array(length);
  const right = new Float64Array(length);
  for (let t = 0; t < DIM_T; t++) {
    re.fill(0);
    im.fill(0);
    for (let f = 0; f < bins; f++) {
      const at = f * DIM_T + t;
      const lr = spec[at] as number;
      // A real signal's lowest bin has no imaginary part: the inverse ignores it.
      const li = f === 0 ? 0 : (spec[plane + at] as number);
      const rr = spec[2 * plane + at] as number;
      const ri = f === 0 ? 0 : (spec[3 * plane + at] as number);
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
  const outL = new Float32Array(CHUNK);
  const outR = new Float32Array(CHUNK);
  for (let i = 0; i < CHUNK; i++) {
    const e = scale / (envelope[i + TRIM] as number);
    outL[i] = (left[i + TRIM] as number) * e;
    outR[i] = (right[i + TRIM] as number) * e;
  }
  return [outL, outR];
}

/** How many chunks a song of `samples` samples is cut into: those that start before its end. */
export const chunksOf = (samples: number, step = STEP) => Math.ceil((samples + TRIM) / step);

/** Stereo sound, the first sample of which is sample `from` of the song. */
export type Stretch = {
  readonly from: number;
  readonly left: Float32Array;
  readonly right: Float32Array;
};

/** A part of a song and the whole of it are read apart, and may be off by this many samples. */
const MAX_LAG = 1000;
const LAG_WINDOW = 4096;

/** How many samples later than `part` says its sound is found in `whole`. */
function lagOf(part: Stretch, whole: Stretch): number {
  // Compared where the part is loudest: silence fits anywhere.
  let loudest = 0;
  let spot = -1;
  const end = Math.min(part.left.length, whole.left.length - part.from - MAX_LAG) - LAG_WINDOW;
  for (let at = Math.max(0, MAX_LAG - part.from); at <= end; at += LAG_WINDOW) {
    let energy = 0;
    for (let i = 0; i < LAG_WINDOW; i += 4) energy += (part.left[at + i] as number) ** 2;
    if (energy <= loudest) continue;
    loudest = energy;
    spot = at;
  }
  if (spot < 0) return 0;
  let best = 0;
  let least = Number.POSITIVE_INFINITY;
  for (let lag = -MAX_LAG; lag <= MAX_LAG; lag++) {
    let error = 0;
    for (let i = 0; i < LAG_WINDOW && error < least; i++)
      error +=
        ((part.left[spot + i] as number) - (whole.left[part.from + spot + lag + i] as number)) ** 2;
    if (error >= least) continue;
    least = error;
    best = lag;
  }
  return best;
}

/** A channel moved `lag` samples later, or earlier when it is below 0. */
function shifted(channel: Float32Array, lag: number): Float32Array {
  const out = new Float32Array(channel.length);
  if (lag >= 0) out.set(channel.subarray(0, channel.length - lag), lag);
  else out.set(channel.subarray(-lag));
  return out;
}

/** Where a song is when the next chunk is started on, and how fast chunks are made. */
export type Listening = {
  /** The sample heard. */
  at: number;
  /** The song moves on from there while chunks are made. */
  playing: boolean;
  /** How many samples of the song pass while a chunk is made. */
  pace: number;
};

/**
 * One song's instrumental, without `voices`, made a chunk at a time and in any order, `step` samples
 * apart. For each chunk: `next` picks it, `draw` gives the model's input, and `keep` takes the
 * model's answer.
 */
export function createSeparation(voices: KaraokeVoices = "all", step = STEP) {
  const { bins, level } = MODELS[voices];
  /** The first sample of a chunk in the song. The first one starts in the silence before it. */
  const startOf = (chunk: number) => chunk * step - TRIM;
  let song: Stretch = { from: 0, left: new Float32Array(0), right: new Float32Array(0) };
  /** The song's length, or null while only a part of the song is here. */
  let length: number | null = null;
  /** Turns the song down to MAX_PEAK for the model. Its answers are turned back up. */
  let gain = 1;
  /** How many samples later the song's sound is than where the first part of it said. */
  let moved = 0;
  /** The gain and the place each chunk was drawn with: both may change before its answer comes. */
  const drawn = new Map<number, { gain: number; moved: number }>();
  const made = new Map<number, readonly [Float32Array, Float32Array]>();

  const last = () => (length === null ? Number.POSITIVE_INFINITY : chunksOf(length, step) - 1);
  /** Where a chunk ends. The song's last ones end with the silence audio-separator adds to it. */
  const endOf = (chunk: number) => {
    const end = startOf(chunk) + CHUNK;
    return length === null ? end : Math.min(end, length + GEN + TRIM - (length % GEN));
  };
  /** The chunk's sound is here: all of it, up to the song's own start and end. */
  const heard = (chunk: number) =>
    (song.from === 0 || startOf(chunk) >= song.from) &&
    (length !== null || startOf(chunk) + CHUNK <= song.from + song.left.length);

  /** The chunks made so far, blended where they overlap, from sample `from` up to `to`. */
  function blended(from: number, to: number): Stretch {
    const left = new Float32Array(to - from);
    const right = new Float32Array(to - from);
    const weight = new Float32Array(to - from);
    const first = Math.max(0, Math.floor((from + TRIM - CHUNK) / step));
    for (let chunk = first; startOf(chunk) < to; chunk++) {
      const parts = made.get(chunk);
      if (!parts) continue;
      const start = startOf(chunk);
      const end = endOf(chunk);
      const window = blendWindow(end - start);
      for (let s = Math.max(from, start); s < Math.min(to, end); s++) {
        const w = window[s - start] as number;
        const at = s - from;
        left[at] = (left[at] as number) + (parts[0][s - start] as number) * w;
        right[at] = (right[at] as number) + (parts[1][s - start] as number) * w;
        weight[at] = (weight[at] as number) + w;
      }
    }
    for (let i = 0; i < weight.length; i++) {
      const w = weight[i] as number;
      if (w === 0) continue;
      left[i] = (left[i] as number) / w;
      right[i] = (right[i] as number) / w;
    }
    return { from, left, right };
  }

  /** What can play because a chunk is made, blended with the chunks made beside it. */
  function stretch(chunk: number): Stretch {
    const start = startOf(chunk);
    const end = endOf(chunk);
    // A chunk's edges are poor where no other chunk covers them.
    const from = chunk === 0 || made.has(chunk - 1) ? start : start + TRIM;
    const to = chunk === last() || made.has(chunk + 1) ? end : end - TRIM;
    return blended(Math.max(0, from), Math.min(length ?? to, to));
  }

  /** The last chunk whose sound may be here. */
  const top = () => Math.min(last(), Math.floor((song.from + song.left.length + TRIM) / step));
  /**
   * The chunk heard at sample `at`. Of the two over a spot, the later one: it has more of what
   * comes next. It starts TRIM samples before `at`, since a chunk's first samples are poor.
   */
  const hereOf = (at: number) => Math.min(top(), Math.max(0, Math.floor(at / step)));

  /**
   * The first of the `wanted` chunks from which on each is made before the song gets there, one
   * after the other. A computer slower than the song gets a chunk further on: the singer leaves
   * later, but doesn't come back between chunks. Null when there is no such chunk.
   */
  function inTime(
    { at, playing, pace }: Listening,
    wanted: (chunk: number) => boolean,
  ): number | null {
    let first: number | null = null;
    /** How many samples from now the chunks after must be started on. */
    let start = Number.POSITIVE_INFINITY;
    for (let chunk = top(); chunk >= hereOf(at); chunk--) {
      if (!wanted(chunk)) continue;
      const from = chunk * step - at;
      // The first chunk may come while the song is in it: some of it is still ahead.
      if (start < pace || (playing && from + step <= pace)) break;
      first = chunk;
      start = Math.min(from, start) - pace;
    }
    return first;
  }

  return {
    /** The model's input and output: [batch 1][left and right, real and imaginary][bins][frames]. */
    shape: [1, 4, bins, DIM_T] as const,

    /**
     * The song's sound, or the part of it that is here so far. `whole` says that it is all of it.
     * Chunks already made stay, moved to where the whole song has their sound. Gives back how many
     * samples later that is.
     */
    hear(part: Stretch, whole: boolean): number {
      const lag = whole && song.left.length > 0 ? lagOf(song, part) : 0;
      moved += lag;
      if (lag !== 0)
        for (const [chunk, [left, right]] of made)
          made.set(chunk, [shifted(left, lag), shifted(right, lag)]);
      song = part;
      length = whole ? part.left.length : null;
      let peak = 0;
      for (const channel of [part.left, part.right])
        for (const x of channel) peak = Math.max(peak, Math.abs(x));
      gain = peak > MAX_PEAK ? MAX_PEAK / peak : 1;
      return lag;
    },

    /**
     * The chunk to make now for someone listening: the first one from which on all the rest is made
     * before it is heard, as long as it starts within `reach` samples. When `reach` has no end,
     * what was skipped follows. Null when there is none, or its sound isn't here. `besides` is a
     * chunk already on its way.
     */
    next(listening: Listening, reach = Number.POSITIVE_INFINITY, besides?: number): number | null {
      const wanted = (chunk: number) => chunk !== besides && !made.has(chunk) && heard(chunk);
      const chunk = inTime(listening, wanted);
      if (chunk !== null && startOf(chunk) < listening.at + reach) return chunk;
      if (chunk === null && reach === Number.POSITIVE_INFINITY)
        for (let skipped = 0; skipped <= top(); skipped++) if (wanted(skipped)) return skipped;
      return null;
    },

    /** The song's last chunk, or null while its end isn't here. */
    get last(): number | null {
      return length === null ? null : last();
    },

    /** The sample from which the song plays to its end without its singer, or null for none. */
    clearFrom(listening: Listening): number | null {
      let chunk = inTime(listening, (c) => !made.has(c) && heard(c)) ?? top() + 1;
      while (chunk > hereOf(listening.at) && made.has(chunk - 1)) chunk--;
      return chunk > top() ? null : Math.max(0, chunk * step);
    },

    /** The model's input for a chunk. */
    draw(chunk: number): Float32Array {
      const start = startOf(chunk);
      const cut = (channel: Float32Array) => {
        const out = new Float32Array(CHUNK);
        const from = Math.max(start, song.from);
        const to = Math.min(start + CHUNK, song.from + channel.length);
        for (let s = from; s < to; s++) out[s - start] = (channel[s - song.from] as number) * gain;
        return out;
      };
      drawn.set(chunk, { gain, moved });
      return spectrogram(cut(song.left), cut(song.right), bins);
    },

    /** Take the model's answer for a chunk. Gives back what can play because of it. */
    keep(chunk: number, answer: Float32Array): Stretch {
      const from = drawn.get(chunk) ?? { gain, moved };
      drawn.delete(chunk);
      const [left, right] = sound(answer, level / from.gain);
      const lag = moved - from.moved;
      made.set(chunk, lag === 0 ? [left, right] : [shifted(left, lag), shifted(right, lag)]);
      return stretch(chunk);
    },

    /** What can play so far: a stretch for each chunk made. */
    playable: (): Stretch[] => [...made.keys()].map(stretch),

    /** Every chunk of the whole song is made. */
    get done(): boolean {
      return length !== null && made.size === chunksOf(length, step);
    },

    blended,
  };
}

export type Separation = ReturnType<typeof createSeparation>;

/** The sound three chunks need for someone listening at sample `at`: over ten seconds of music. */
export const soundFor = (at: number): readonly [from: number, to: number] => [
  Math.max(0, at - STEP - TRIM),
  at + 2 * STEP + CHUNK,
];
