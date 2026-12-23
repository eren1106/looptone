// Plays a song and its instrumental side by side, sample for sample, so that the singer can be
// turned down by any amount: what is heard is the song less some of (song − instrumental). Used by
// karaoke's audio worklet.

/** Sound is kept as 16-bit numbers, half the space of floats, with room for peaks up to 2. */
const SCALE = 16_384;
/** What can play is noted in blocks of this many samples. */
const BLOCK = 512;

/** How many samples of the song each sample played is made from: a windowed-sinc resampler. */
const TAPS = 32;
const PHASES = 256;
/** The singer fades out or in over this long. */
const SINGER_FADE_S = 0.15;
/** Jumps, starts and stops fade over this long, too short to hear, so that they never click. */
const JUMP_FADE_S = 0.008;
/** Off by less than this, the song plays on: the page only knows roughly where it is. */
const TOLERANCE_S = 0.06;

type Pair = readonly [Int16Array, Int16Array];

/** A song or a part of it from sample `from` on, and as much of its instrumental as is made. */
export type Tape = {
  readonly from: number;
  readonly song: Pair;
  readonly music: Pair;
  /** 1 for each block whose instrumental is made. */
  readonly ready: Uint8Array;
};

export function toInt16(channel: Float32Array): Int16Array {
  const out = new Int16Array(channel.length);
  for (let i = 0; i < out.length; i++)
    out[i] = Math.max(-32_768, Math.min(32_767, Math.round((channel[i] as number) * SCALE)));
  return out;
}

/** A tape of a song with none of its instrumental yet. */
export function newTape(from: number, left: Float32Array, right: Float32Array): Tape {
  const { length } = left;
  return {
    from,
    song: [toInt16(left), toInt16(right)],
    music: [new Int16Array(length), new Int16Array(length)],
    ready: new Uint8Array(Math.ceil(length / BLOCK)),
  };
}

/** Put a stretch of the instrumental, from sample `from` of the song, on a tape. */
export function record(tape: Tape, from: number, left: Int16Array, right: Int16Array): void {
  const { length } = tape.song[0];
  const start = Math.max(0, from - tape.from);
  const end = Math.min(length, from - tape.from + left.length);
  if (end <= start) return;
  const skip = start - (from - tape.from);
  tape.music[0].set(left.subarray(skip, skip + end - start), start);
  tape.music[1].set(right.subarray(skip, skip + end - start), start);
  // The song's last block is a short one.
  const to = end === length ? tape.ready.length : Math.floor(end / BLOCK);
  tape.ready.fill(1, Math.ceil(start / BLOCK), to);
}

/** The resampler's weights for each phase between two samples, `cutoff` 1 keeping every pitch. */
function weights(cutoff: number): Float32Array {
  const table = new Float32Array((PHASES + 1) * TAPS);
  for (let phase = 0; phase <= PHASES; phase++) {
    let sum = 0;
    for (let tap = 0; tap < TAPS; tap++) {
      const x = tap - TAPS / 2 + 1 - phase / PHASES;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x * cutoff) / (Math.PI * x * cutoff);
      // A Blackman window, zero at both ends.
      const at = Math.PI * Math.min(1, Math.abs(x) / (TAPS / 2));
      const w = sinc * (0.42 + 0.5 * Math.cos(at) + 0.08 * Math.cos(2 * at));
      table[phase * TAPS + tap] = w;
      sum += w;
    }
    for (let tap = 0; tap < TAPS; tap++)
      table[phase * TAPS + tap] = (table[phase * TAPS + tap] as number) / sum;
  }
  return table;
}

/** A spot on a tape that is playing, and how much of the singer is taken out there. */
type Head = { tape: Tape; at: number; removed: number };

/** Plays tapes at the speakers' rate. `seconds` below are the audio clock's. */
export class TapePlayer {
  private tape: Tape | null = null;
  private now: Head | null = null;
  /** What played before a jump, still fading out. */
  private before: Head | null = null;
  /** How far the fade from `before` to `now` is, from 0 to 1. */
  private fade = 1;
  /** How much of the singer to take out: 1 for all. */
  private remove = 1;
  private readonly table: Float32Array;
  private readonly step: number;
  private readonly spare: [Float32Array, Float32Array];

  constructor(
    private readonly songRate: number,
    private readonly rate: number,
    /** The most samples asked for at once. */
    block: number,
  ) {
    this.step = songRate / rate;
    this.table = weights(Math.min(1, rate / songRate));
    this.spare = [new Float32Array(block), new Float32Array(block)];
  }

  /** Play from this tape from now on. `shift` is how many samples later it has the same sound. */
  load(tape: Tape, shift: number): void {
    this.tape = tape;
    const { now } = this;
    if (now) this.jump({ tape, at: now.at + shift, removed: now.removed });
  }

  /** More of the instrumental is made. */
  add(from: number, left: Int16Array, right: Int16Array): void {
    const { tape, now } = this;
    if (!tape) return;
    if (now) {
      // Better sound for a spot playing now eases in: a sudden change would click.
      const at = Math.ceil(now.at);
      const ease = Math.round(JUMP_FADE_S * this.songRate);
      for (let i = 0; i < ease; i++) {
        const s = at + i;
        if (s < from || s >= from + left.length || !this.made(tape, s)) continue;
        const share = i / ease;
        for (const [channel, fresh] of [left, right].entries()) {
          const old = tape.music[channel as 0 | 1][s - tape.from] as number;
          fresh[s - from] = old + ((fresh[s - from] as number) - old) * share;
        }
      }
    }
    record(tape, from, left, right);
  }

  /** How much of the singer to leave in: 0 for none, 1 for the song as it is. */
  setSinger(level: number): void {
    this.remove = 1 - level;
  }

  /** The song is at `at` seconds now: play from there, or play on when that is about right. */
  play(at: number): void {
    if (!this.tape) return;
    const sample = at * this.songRate;
    if (this.now && Math.abs(this.now.at - sample) < TOLERANCE_S * this.songRate) return;
    const removed = this.made(this.tape, Math.floor(sample)) ? this.remove : 0;
    this.jump({ tape: this.tape, at: sample, removed });
  }

  pause(): void {
    if (this.now) this.jump(null);
  }

  private jump(to: Head | null): void {
    this.before = this.now;
    this.now = to;
    this.fade = 0;
  }

  /** The instrumental is made at sample `s` of the song. */
  private made(tape: Tape, s: number): boolean {
    return tape.ready[Math.floor((s - tape.from) / BLOCK)] === 1;
  }

  /** Fill `left` and `right` with what comes next. */
  render(left: Float32Array, right: Float32Array): void {
    const { length } = left;
    if (this.now) this.read(this.now, left, right);
    else {
      left.fill(0);
      right.fill(0);
    }
    if (this.fade >= 1) return;
    const [oldLeft, oldRight] = this.spare;
    if (this.before) this.read(this.before, oldLeft, oldRight, length);
    else {
      oldLeft.fill(0);
      oldRight.fill(0);
    }
    const perSample = 1 / (JUMP_FADE_S * this.rate);
    for (let i = 0; i < length; i++) {
      this.fade = Math.min(1, this.fade + perSample);
      left[i] = (oldLeft[i] as number) * (1 - this.fade) + (left[i] as number) * this.fade;
      right[i] = (oldRight[i] as number) * (1 - this.fade) + (right[i] as number) * this.fade;
    }
    if (this.fade >= 1) this.before = null;
  }

  /** The next `length` samples at a head, which moves on. Silence where the tape has no song. */
  private read(head: Head, left: Float32Array, right: Float32Array, length = left.length): void {
    const { tape } = head;
    const [songL, songR] = tape.song;
    const [musicL, musicR] = tape.music;
    const { table, step } = this;
    const fadeStep = 1 / (SINGER_FADE_S * this.rate);
    // The singer must be back before the instrumental made so far runs out.
    const ahead = Math.ceil(SINGER_FADE_S * this.songRate) + BLOCK;
    let goal = 0;
    for (let i = 0; i < length; i++, head.at += step) {
      const whole = Math.floor(head.at);
      if (i % 32 === 0) {
        const soon = Math.min(whole + ahead, tape.from + songL.length - 1);
        goal = this.made(tape, whole) && this.made(tape, soon) ? this.remove : 0;
      }
      const change = goal - head.removed;
      head.removed += Math.max(-fadeStep, Math.min(fadeStep, change));

      const first = whole - tape.from - TAPS / 2 + 1;
      if (first < -TAPS || first >= songL.length) {
        left[i] = 0;
        right[i] = 0;
        continue;
      }
      const place = (head.at - whole) * PHASES;
      const phase = Math.floor(place);
      const between = place - phase;
      const row = phase * TAPS;
      let sl = 0;
      let sr = 0;
      let ml = 0;
      let mr = 0;
      const from = Math.max(0, -first);
      const to = Math.min(TAPS, songL.length - first);
      for (let tap = from; tap < to; tap++) {
        const a = table[row + tap] as number;
        const w = a + ((table[row + TAPS + tap] as number) - a) * between;
        const s = first + tap;
        sl += w * (songL[s] as number);
        sr += w * (songR[s] as number);
        ml += w * (musicL[s] as number);
        mr += w * (musicR[s] as number);
      }
      left[i] = (sl - (sl - ml) * head.removed) / SCALE;
      right[i] = (sr - (sr - mr) * head.removed) / SCALE;
    }
  }
}
