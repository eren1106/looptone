// A fast Fourier transform for lengths that are a power of two times a small odd number, such as
// the 5120 (5 × 1024) of the karaoke model's spectrogram. The odd part is a plain DFT over the
// power-of-two transforms (one Cooley-Tukey step); the power-of-two part is an iterative radix-2.

export type Fft = {
  readonly size: number;
  /** Transform `re` and `im` in place. */
  forward(re: Float64Array, im: Float64Array): void;
  /** The inverse transform, scaled by 1/size, in place. */
  inverse(re: Float64Array, im: Float64Array): void;
};

/** An FFT of `size` = 2^k × m, with m odd and at most 15. */
export function createFft(size: number): Fft {
  let p = 1;
  while (size % (p * 2) === 0) p *= 2;
  const m = size / p;
  if (!Number.isInteger(m) || m > 15) throw new Error(`No FFT for size ${size}`);

  // Twiddles e^(-2πi j / size), for every j.
  const cos = new Float64Array(size);
  const sin = new Float64Array(size);
  for (let j = 0; j < size; j++) {
    cos[j] = Math.cos((2 * Math.PI * j) / size);
    sin[j] = -Math.sin((2 * Math.PI * j) / size);
  }
  const bits = Math.log2(p);
  const reverse = new Uint32Array(p);
  for (let i = 0; i < p; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    reverse[i] = r;
  }
  // The m sub-sequences x[j·m + r], each transformed at length p.
  const subRe = Array.from({ length: m }, () => new Float64Array(p));
  const subIm = Array.from({ length: m }, () => new Float64Array(p));
  const yRe = new Float64Array(m);
  const yIm = new Float64Array(m);
  const stride = size / p;

  /** Radix-2 FFT of length p in place, with twiddles taken from the size-long table. */
  function fft2(re: Float64Array, im: Float64Array): void {
    for (let i = 0; i < p; i++) {
      const j = reverse[i] as number;
      if (j > i) {
        const tr = re[i] as number;
        re[i] = re[j] as number;
        re[j] = tr;
        const ti = im[i] as number;
        im[i] = im[j] as number;
        im[j] = ti;
      }
    }
    for (let len = 2; len <= p; len *= 2) {
      const half = len / 2;
      const step = (p / len) * stride;
      for (let start = 0; start < p; start += len) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * step] as number;
          const wi = sin[k * step] as number;
          const a = start + k;
          const b = a + half;
          const br = re[b] as number;
          const bi = im[b] as number;
          const tr = br * wr - bi * wi;
          const ti = br * wi + bi * wr;
          const ar = re[a] as number;
          const ai = im[a] as number;
          re[b] = ar - tr;
          im[b] = ai - ti;
          re[a] = ar + tr;
          im[a] = ai + ti;
        }
      }
    }
  }

  function forward(re: Float64Array, im: Float64Array): void {
    if (m === 1) {
      fft2(re, im);
      return;
    }
    for (let r = 0; r < m; r++) {
      const sr = subRe[r] as Float64Array;
      const si = subIm[r] as Float64Array;
      for (let j = 0; j < p; j++) {
        sr[j] = re[j * m + r] as number;
        si[j] = im[j * m + r] as number;
      }
      fft2(sr, si);
    }
    for (let k1 = 0; k1 < p; k1++) {
      for (let r = 0; r < m; r++) {
        const w = (r * k1) % size;
        const sr = (subRe[r] as Float64Array)[k1] as number;
        const si = (subIm[r] as Float64Array)[k1] as number;
        const wr = cos[w] as number;
        const wi = sin[w] as number;
        yRe[r] = sr * wr - si * wi;
        yIm[r] = sr * wi + si * wr;
      }
      for (let k2 = 0; k2 < m; k2++) {
        let accR = 0;
        let accI = 0;
        for (let r = 0; r < m; r++) {
          const w = ((r * k2) % m) * p;
          const wr = cos[w] as number;
          const wi = sin[w] as number;
          const vr = yRe[r] as number;
          const vi = yIm[r] as number;
          accR += vr * wr - vi * wi;
          accI += vr * wi + vi * wr;
        }
        re[k1 + p * k2] = accR;
        im[k1 + p * k2] = accI;
      }
    }
  }

  function inverse(re: Float64Array, im: Float64Array): void {
    for (let i = 0; i < size; i++) im[i] = -(im[i] as number);
    forward(re, im);
    for (let i = 0; i < size; i++) {
      re[i] = (re[i] as number) / size;
      im[i] = -(im[i] as number) / size;
    }
  }

  return { size, forward, inverse };
}
