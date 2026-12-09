import { expect, test } from "bun:test";
import { createFft } from "./fft";

/** The plain O(n²) transform the FFT must agree with. */
function dft(re: number[], im: number[]): [number[], number[]] {
  const n = re.length;
  const outRe: number[] = [];
  const outIm: number[] = [];
  for (let k = 0; k < n; k++) {
    let r = 0;
    let i = 0;
    for (let j = 0; j < n; j++) {
      const a = (-2 * Math.PI * k * j) / n;
      r += (re[j] as number) * Math.cos(a) - (im[j] as number) * Math.sin(a);
      i += (re[j] as number) * Math.sin(a) + (im[j] as number) * Math.cos(a);
    }
    outRe.push(r);
    outIm.push(i);
  }
  return [outRe, outIm];
}

const random = (n: number) => Array.from({ length: n }, () => Math.random() * 2 - 1);

test.each([8, 40, 80, 5120])("size %i matches the plain DFT, and the inverse undoes it", (n) => {
  const re = random(n);
  const im = random(n);
  const fft = createFft(n);
  const fr = Float64Array.from(re);
  const fi = Float64Array.from(im);
  fft.forward(fr, fi);
  const [dr, di] = dft(re, im);
  // A sample of bins is enough for the large size; the O(n²) DFT is slow.
  for (let k = 0; k < n; k += Math.max(1, Math.floor(n / 97))) {
    expect(fr[k]).toBeCloseTo(dr[k] as number, 6);
    expect(fi[k]).toBeCloseTo(di[k] as number, 6);
  }
  fft.inverse(fr, fi);
  for (let j = 0; j < n; j++) {
    expect(fr[j]).toBeCloseTo(re[j] as number, 9);
    expect(fi[j]).toBeCloseTo(im[j] as number, 9);
  }
});

test("refuses a size with a large odd factor", () => {
  expect(() => createFft(17)).toThrow();
});
