import { describe, expect, test } from "bun:test";
import { chunksOf, createSeparation, type Separation, type Stretch } from "./mdx";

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
    for (let chunk = separation.next(at); chunk !== null; chunk = separation.next(at)) {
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
      const { from, left } = make(separation, separation.next(at) as number);
      expect(from).toBeLessThanOrEqual(at);
      expect(from + left.length).toBeGreaterThanOrEqual(Math.min(N, at + 44_100));
    }
  });

  test("starts on a part of the song and keeps its chunks once the rest is here", () => {
    const separation = createSeparation();
    separation.hear(part(44_100 * 4, 44_100 * 11), false);
    const chunk = separation.next(44_100 * 5) as number;
    expect(chunk).toBe(1);
    expect(difference(make(separation, chunk))).toBeLessThan(0.01);
    // The chunks beside it need sound that isn't here.
    expect(separation.next(44_100 * 5)).toBeNull();
    expect(separation.done).toBe(false);

    separation.hear(song, true);
    expect(separation.next(44_100 * 5)).toBe(2);
    expect(separation.next(44_100 * 5, undefined, 2)).toBe(0);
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

  test("makes only what is heard soon when asked for no more", () => {
    const separation = createSeparation();
    separation.hear(song, true);
    expect(separation.next(44_100 * 6, 44_100 * 2)).toBe(1);
    expect(separation.next(44_100 * 6, 44_100 * 2, 1)).toBeNull();
    expect(separation.next(44_100 * 6, 44_100 * 4, 1)).toBe(2);
  });
});
