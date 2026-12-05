import { expect, test } from "bun:test";
import type { Track, VideoId } from "@looptone/core";
import { artistNames, formatDuration, formatTime, greeting } from "./format";

test("formatTime shows minutes and seconds, and hours from one hour up", () => {
  expect(formatTime(0)).toBe("0:00");
  expect(formatTime(9_999)).toBe("0:09");
  expect(formatTime(228_000)).toBe("3:48");
  expect(formatTime(3_723_000)).toBe("1:02:03");
});

test("formatTime shows 0:00 for a time the audio element does not know yet", () => {
  expect(formatTime(Number.NaN)).toBe("0:00");
  expect(formatTime(-5_000)).toBe("0:00");
});

test("an unknown length shows as nothing", () => {
  expect(formatDuration(0)).toBe("");
  expect(formatDuration(228_000)).toBe("3:48");
});

test("artistNames joins every artist", () => {
  const track: Track = {
    videoId: "aaaaaaaaaaa" as VideoId,
    title: "Song",
    artists: [
      { id: "1", name: "First Artist" },
      { id: "2", name: "Second Artist" },
    ],
    durationMs: 0,
    artworkUrl: "",
    kind: "official-audio",
  };
  expect(artistNames(track)).toBe("First Artist, Second Artist");
});

test("greeting follows the time of day", () => {
  expect(greeting(5)).toBe("Good morning");
  expect(greeting(11)).toBe("Good morning");
  expect(greeting(12)).toBe("Good afternoon");
  expect(greeting(17)).toBe("Good afternoon");
  expect(greeting(18)).toBe("Good evening");
  expect(greeting(2)).toBe("Good evening");
});
