// The speed test's input: one piece of a made-up song (chords, bass, drums and a voice in the
// middle), cut and turned into a spectrogram by karaoke's own code (packages/core/src/mdx.ts),
// exactly what the model is given in the app. Saved as float32, little-endian.
//
// Usage, from the repository root: bun spikes/android/karaoke-speed/prepare.ts <out dir>
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { separate } from "@looptone/core/mdx";

const out = process.argv[2];
if (!out) throw new Error("usage: bun prepare.ts <out dir>");

const RATE = 44_100;
const n = RATE * 8;
const left = new Float32Array(n);
const right = new Float32Array(n);

// The same "random" noise every run.
let seed = 1;
const noise = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 31 - 1;
};
const add = (i: number, v: number, pan: number) => {
  left[i] = (left[i] as number) + v * (1 - pan);
  right[i] = (right[i] as number) + v * (1 + pan);
};

const chords = [
  [261.63, 329.63, 392.0],
  [220.0, 261.63, 329.63],
  [174.61, 220.0, 261.63],
  [196.0, 246.94, 293.66],
];
const melody = [329.63, 392.0, 440.0, 392.0, 329.63, 293.66, 261.63, 293.66];
// Formants of an "ah": what makes a voice sound like a voice.
const formant = (f: number) =>
  Math.exp(-(((f - 800) / 120) ** 2)) +
  0.6 * Math.exp(-(((f - 1150) / 140) ** 2)) +
  0.3 * Math.exp(-(((f - 2900) / 250) ** 2));

for (let i = 0; i < n; i++) {
  const t = i / RATE;
  const chord = chords[Math.floor(t / 2) % 4] as number[];
  const sinceChord = t % 2;
  for (const f of chord)
    for (let h = 1; h <= 4; h++)
      add(i, (0.05 / h) * Math.sin(2 * Math.PI * f * h * t) * Math.exp(-1.5 * sinceChord), -0.4);
  const beat = t % 0.5;
  const root = (chord[0] as number) / 4;
  add(i, 0.2 * Math.sin(2 * Math.PI * root * t) * Math.exp(-4 * beat), 0);
  add(i, 0.5 * Math.sin(2 * Math.PI * (45 + 75 * Math.exp(-beat * 30)) * t) * Math.exp(-beat * 18), 0);
  const offbeat = (t + 0.125) % 0.25;
  if (offbeat < 0.03) add(i, 0.08 * noise() * (1 - offbeat / 0.03), 0.5);
  const note = melody[Math.floor(t / 0.5) % melody.length] as number;
  const pitch = note * (1 + 0.005 * Math.sin(2 * Math.PI * 5.5 * t));
  const inNote = t % 0.5;
  const envelope = Math.min(1, inNote / 0.04) * Math.min(1, (0.5 - inNote) / 0.06);
  let voice = 0;
  for (let h = 1; h <= 20; h++) voice += (formant(pitch * h) / h) * Math.sin(2 * Math.PI * pitch * h * t);
  add(i, 0.25 * envelope * voice, 0);
}

let saved = false;
await separate(left, right, async (spectrogram) => {
  writeFileSync(join(out, "input.bin"), new Uint8Array(spectrogram.buffer));
  saved = true;
  throw new Error("captured");
}).catch((e: Error) => {
  if (e.message !== "captured") throw e;
});
if (!saved) throw new Error("no piece was made");
console.log(`input.bin: one piece, ${(4 * 2560 * 256 * 4) / 1e6} MB`);
