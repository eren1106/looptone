import { describe, expect, test } from "bun:test";
import { chunksOf, createSeparation, type Separation, type Stretch, WIDE_STEP } from "./mdx";

/** Eleven seconds of mock sound, different on each side and louder than the model may hear. */
const N = 44_100 * 11 + 321;
/** A sound that starts or stops at once holds pitches the model never sees: this one fades. */
const fade = (i: number) => Math.min(1, i / 4410, (N - 1 - i) / 4410);
const wave = (hz: number, level: number) =>
  Float32Array.from(
    { length: N },
    (_, i) => level * fade(i) * Math.sin((2 * Math.PI * hz * i) / 44_100),
  );
const song: Stretch = { from: 0, left: wave(220, 1.2), right: wave(330, 0.4) };

/** A mock model that finds no singer: it answers with what it heard. */
const make = (separation: Separation, chunk: number) =>
  separation.keep(chunk, separation.draw(chunk));

/** Someone standing at a spot, or listening from it while a chunk takes `pace` samples. */
const standing = (at: number) => ({ at, playing: false, pace: 0 });
const playing = (at: number, pace: number) => ({ at, playing: true, pace });

/** The biggest difference between a stretch and the same spot of the song. */
function difference(stretch: Stretch): number {
  let most = 0;
  for (let i = 0; i < stretch.left.length; i++)
    most = Math.max(
      most,
      Math.abs((stretch.left[i] as number) - (song.left[stretch.from + i] as number)),
      Math.abs((stretch.right[i] as number) - (song.right[stretch.from + i] as number)),
    );
  return most;
}

const part = (from: number, to: number): Stretch => ({
  from,
  left: song.left.slice(from, to),
  right: song.right.slice(from, to),
});

describe("removing vocals a chunk at a time", () => {
  test("a song with no singer comes back as it was, from any spot", () => {
    const separation = createSeparation();
    separation.hear(song, true);
    const at = 44_100 * 6;
    const order: number[] = [];
    for (
      let chunk = separation.next(standing(at));
      chunk !== null;
      chunk = separation.next(standing(at))
    ) {
      order.push(chunk);
      // Each stretch can play at once, before the chunks beside it are made.
      expect(difference(make(separation, chunk))).toBeLessThan(0.01);
    }
    // The chunk being heard first, then what follows, then what came before.
    expect(order).toEqual([1, 2, 0]);
    expect(order).toHaveLength(chunksOf(N));
    expect(separation.done).toBe(true);
    expect(difference(separation.blended(0, N))).toBeLessThan(0.01);
  });

  test("the first stretch covers the spot being heard and the seconds after it", () => {
    for (const at of [0, 44_100 * 3, 44_100 * 5, N - 100]) {
      const separation = createSeparation();
      separation.hear(song, true);
      const { from, left } = make(separation, separation.next(standing(at)) as number);
      expect(from).toBeLessThanOrEqual(at);
      expect(from + left.length).toBeGreaterThanOrEqual(Math.min(N, at + 44_100));
    }
  });

  test("starts on a part of the song and keeps its chunks once the rest is here", () => {
    const separation = createSeparation();
    separation.hear(part(44_100 * 4, 44_100 * 11), false);
    const chunk = separation.next(standing(44_100 * 5)) as number;
    expect(chunk).toBe(1);
    expect(difference(make(separation, chunk))).toBeLessThan(0.01);
    // The chunks beside it need sound that isn't here.
    expect(separation.next(standing(44_100 * 5))).toBeNull();
    expect(separation.done).toBe(false);

    separation.hear(song, true);
    expect(separation.next(standing(44_100 * 5))).toBe(2);
    expect(separation.next(standing(44_100 * 5), undefined, 2)).toBe(0);
  });

  test("moves chunks made from a part that was read a little off", () => {
    const separation = createSeparation();
    // The part says it starts 22 samples before where the song really has that sound.
    separation.hear({ ...part(44_100 * 4, 44_100 * 11), from: 44_100 * 4 - 22 }, false);
    make(separation, 1);
    const drawn = separation.draw(1);
    expect(separation.hear(song, true)).toBe(22);
    for (const stretch of separation.playable()) expect(difference(stretch)).toBeLessThan(0.01);
    // An answer that comes late, for a chunk drawn from the part, is moved as well.
    expect(difference(separation.keep(1, drawn))).toBeLessThan(0.01);
  });

  test("the lead singer's model sees fewer pitches, and its answers are turned up", () => {
    const separation = createSeparation("lead");
    separation.hear(song, true);
    expect(separation.shape).toEqual([1, 4, 2048, 256]);
    const drawn = separation.draw(1);
    expect(drawn).toHaveLength(4 * 2048 * 256);
    const { from, left } = separation.keep(1, drawn);
    const loudest = Math.max(...left);
    expect(loudest / Math.max(...song.left.slice(from, from + left.length))).toBeCloseTo(1.065, 2);
  });

  test("a computer slower than the song starts where it can stay ahead of it", () => {
    const separation = createSeparation("all", WIDE_STEP);
    const long = Float32Array.from({ length: WIDE_STEP * 10 });
    separation.hear({ from: 0, left: long, right: long }, true);
    // A chunk takes twice as long as the music in it.
    const pace = WIDE_STEP * 2;
    const from = separation.clearFrom(playing(0, pace)) as number;
    const mock = new Float32Array(4 * 2560 * 256);
    const order: number[] = [];
    let at = 0;
    while (at < long.length) {
      const chunk = separation.next(playing(at, pace)) as number;
      at += pace;
      separation.draw(chunk);
      // Made before the song gets there, so the singer never comes back.
      if (chunk * WIDE_STEP < long.length) expect(chunk * WIDE_STEP).toBeGreaterThanOrEqual(at);
      expect(separation.keep(chunk, mock).from).toBeLessThanOrEqual(chunk * WIDE_STEP);
      order.push(chunk);
      const here = Math.floor(at / WIDE_STEP) * WIDE_STEP;
      expect(separation.clearFrom(playing(at, pace))).toBe(Math.max(from, here));
    }
    expect(order).toEqual(order.map((_, i) => from / WIDE_STEP + i));
    // About half of the song.
    expect(from / long.length).toBeCloseTo(0.6, 1);
    // Then what it skipped, to have the whole song for the next time.
    expect(separation.next(standing(0))).not.toBeNull();
  });

  test("says when no singer can be taken out before the song ends", () => {
    const separation = createSeparation();
    separation.hear(song, true);
    expect(separation.clearFrom(playing(N - 44_100, 44_100 * 5))).toBeNull();
    // Still made, for the next time.
    expect(separation.next(playing(N - 44_100, 44_100 * 5))).toBe(0);
    expect(separation.clearFrom(standing(44_100 * 6))).toBeLessThanOrEqual(44_100 * 6);
  });

  test("makes only what is heard soon when asked for no more", () => {
    const separation = createSeparation();
    separation.hear(song, true);
    expect(separation.next(standing(44_100 * 6), 44_100 * 2)).toBe(1);
    expect(separation.next(standing(44_100 * 6), 44_100 * 2, 1)).toBeNull();
    expect(separation.next(standing(44_100 * 6), 44_100 * 4, 1)).toBe(2);
  });
});
