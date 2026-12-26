// A fast Fourier transform for lengths that are a power of two times a small odd number, such as
// the 5120 (5 × 1024) of the karaoke model's spectrogram. The odd part is a plain DFT over the
// power-of-two transforms (one Cooley-Tukey step); the power-of-two part is an iterative radix-4.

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
  // The twiddles of each radix-4 pass, side by side in the order the pass reads them.
  const passes: { quarter: number; w: Float64Array }[] = [];
  for (let quarter = bits % 2 ? 2 : 1; quarter < p; quarter *= 4) {
    const w = new Float64Array(quarter * 6);
    const step = size / (quarter * 4);
    for (let k = 0; k < quarter; k++)
      for (let n = 1; n <= 3; n++) {
        w[k * 6 + n * 2 - 2] = cos[n * k * step] as number;
        w[k * 6 + n * 2 - 1] = sin[n * k * step] as number;
      }
    passes.push({ quarter, w });
  }
  // The m sub-sequences x[j·m + r], each transformed at length p.
  const subRe = Array.from({ length: m }, () => new Float64Array(p));
  const subIm = Array.from({ length: m }, () => new Float64Array(p));
  const yRe = new Float64Array(m);
  const yIm = new Float64Array(m);

  /** FFT of length p in place, by fours, after one pass by twos when p is not a power of four. */
  function fftP(re: Float64Array, im: Float64Array): void {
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
    if (bits % 2)
      for (let a = 0; a < p; a += 2) {
        const br = re[a + 1] as number;
        const bi = im[a + 1] as number;
        re[a + 1] = (re[a] as number) - br;
        im[a + 1] = (im[a] as number) - bi;
        re[a] = (re[a] as number) + br;
        im[a] = (im[a] as number) + bi;
      }
    for (const { quarter, w } of passes) {
      for (let start = 0; start < p; start += quarter * 4) {
        for (let k = 0, t = 0; k < quarter; k++, t += 6) {
          const a = start + k;
          const b = a + quarter;
          const c = b + quarter;
          const d = c + quarter;
          // Bit-reversed order puts the second quarter's input third.
          const cr = re[b] as number;
          const ci = im[b] as number;
          const br = re[c] as number;
          const bi = im[c] as number;
          const dr = re[d] as number;
          const di = im[d] as number;
          const w1r = w[t] as number;
          const w1i = w[t + 1] as number;
          const w2r = w[t + 2] as number;
          const w2i = w[t + 3] as number;
          const w3r = w[t + 4] as number;
          const w3i = w[t + 5] as number;
          const x1r = br * w1r - bi * w1i;
          const x1i = br * w1i + bi * w1r;
          const x2r = cr * w2r - ci * w2i;
          const x2i = cr * w2i + ci * w2r;
          const x3r = dr * w3r - di * w3i;
          const x3i = dr * w3i + di * w3r;
          const x0r = re[a] as number;
          const x0i = im[a] as number;
          const s02r = x0r + x2r;
          const s02i = x0i + x2i;
          const d02r = x0r - x2r;
          const d02i = x0i - x2i;
          const s13r = x1r + x3r;
          const s13i = x1i + x3i;
          const d13r = x1r - x3r;
          const d13i = x1i - x3i;
          re[a] = s02r + s13r;
          im[a] = s02i + s13i;
          re[b] = d02r + d13i;
          im[b] = d02i - d13r;
          re[c] = s02r - s13r;
          im[c] = s02i - s13i;
          re[d] = d02r - d13i;
          im[d] = d02i + d13r;
        }
      }
    }
  }

  function forward(re: Float64Array, im: Float64Array): void {
    if (m === 1) {
      fftP(re, im);
      return;
    }
    for (let r = 0; r < m; r++) {
      const sr = subRe[r] as Float64Array;
      const si = subIm[r] as Float64Array;
      for (let j = 0, at = r; j < p; j++, at += m) {
        sr[j] = re[at] as number;
        si[j] = im[at] as number;
      }
      fftP(sr, si);
    }
    for (let k1 = 0; k1 < p; k1++) {
      for (let r = 0; r < m; r++) {
        // r × k1 is below size, so no wrapping is needed.
        const w = r * k1;
        const sr = (subRe[r] as Float64Array)[k1] as number;
        const si = (subIm[r] as Float64Array)[k1] as number;
        const wr = cos[w] as number;
        const wi = sin[w] as number;
        yRe[r] = sr * wr - si * wi;
        yIm[r] = sr * wi + si * wr;
      }
      for (let k2 = 0; k2 < m; k2++) {
        let accR = yRe[0] as number;
        let accI = yIm[0] as number;
        for (let r = 1, w = k2; r < m; r++) {
          const wr = cos[w * p] as number;
          const wi = sin[w * p] as number;
          const vr = yRe[r] as number;
          const vi = yIm[r] as number;
          accR += vr * wr - vi * wi;
          accI += vr * wi + vi * wr;
          w += k2;
          if (w >= m) w -= m;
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
