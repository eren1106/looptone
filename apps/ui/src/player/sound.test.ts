import { expect, test } from "bun:test";
import { GAPLESS_LEAD_S, MAX_BOOST_DB, normalizationGain, parseSound, transition } from "./sound";

test("karaoke starts off, and settings stored before it existed keep it off", () => {
  expect(parseSound(null).karaoke).toBe(false);
  expect(parseSound({ crossfadeS: 4, normalize: false }).karaoke).toBe(false);
  expect(parseSound({ karaoke: true }).karaoke).toBe(true);
  expect(parseSound({ karaoke: "yes" }).karaoke).toBe(false);
});

test("with no crossfade the next song starts just before the end", () => {
  expect(transition(100, 200, 0)).toEqual({ kind: "wait" });
  expect(transition(185, 200, 0)).toEqual({ kind: "preload" });
  const start = transition(199.5, 200, 0);
  expect(start.kind).toBe("start");
  if (start.kind === "start") {
    expect(start.inS).toBeCloseTo(0.5 - GAPLESS_LEAD_S);
    expect(start.fadeS).toBe(0);
  }
});

test("a crossfade starts the next song its length before the end", () => {
  expect(transition(180, 200, 8)).toEqual({ kind: "preload" });
  expect(transition(191.5, 200, 8)).toEqual({ kind: "start", inS: 0.5, fadeS: 8 });
});

test("a seek into the crossfade starts at once and fades over what is left", () => {
  expect(transition(197, 200, 8)).toEqual({ kind: "start", inS: 0, fadeS: 3 });
});

test("a crossfade takes at most half of a short song", () => {
  expect(transition(5, 10, 12)).toEqual({ kind: "start", inS: 0, fadeS: 5 });
});

test("an unknown length never starts the next song", () => {
  expect(transition(10, Number.NaN, 0)).toEqual({ kind: "wait" });
  expect(transition(10, Number.POSITIVE_INFINITY, 5)).toEqual({ kind: "wait" });
});

test("normalization turns loud songs down and quiet songs up a little", () => {
  expect(normalizationGain(6)).toBeCloseTo(0.501, 3);
  expect(normalizationGain(-2)).toBeCloseTo(1.259, 3);
  expect(normalizationGain(-20)).toBeCloseTo(10 ** (MAX_BOOST_DB / 20));
  expect(normalizationGain(null)).toBe(1);
});
