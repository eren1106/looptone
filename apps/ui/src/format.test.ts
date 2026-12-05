import { describe, expect, test } from "bun:test";
import type { Track, TrackId } from "@looptone/core";
import {
  artistNames,
  formatAgo,
  formatBytes,
  formatDuration,
  formatLength,
  formatTime,
  greeting,
  songCount,
} from "./format";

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
    id: "aaaaaaaaaaa" as TrackId,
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

test("songCount uses the singular for one song", () => {
  expect(songCount(0)).toBe("0 songs");
  expect(songCount(1)).toBe("1 song");
  expect(songCount(12)).toBe("12 songs");
});

test("formatLength gives minutes, then hours and minutes", () => {
  expect(formatLength(0)).toBe("");
  expect(formatLength(20_000)).toBe("1 min");
  expect(formatLength(41 * 60_000)).toBe("41 min");
  expect(formatLength(65 * 60_000)).toBe("1 hr 5 min");
  expect(formatLength(120 * 60_000)).toBe("2 hr");
});

describe("formatAgo", () => {
  const now = new Date(2026, 5, 15, 18, 0).getTime();
  const at = (month: number, day: number, hour = 12) => new Date(2026, month, day, hour).getTime();

  test("the same moment, the same day and the day before", () => {
    expect(formatAgo(now - 60_000, now)).toBe("Just now");
    expect(formatAgo(at(5, 15, 1), now)).toBe("Today");
    expect(formatAgo(at(5, 14, 23), now)).toBe("Yesterday");
  });

  test("days, then weeks, months and years", () => {
    expect(formatAgo(at(5, 12), now)).toBe("3 days ago");
    expect(formatAgo(at(5, 3), now)).toBe("12 days ago");
    expect(formatAgo(at(4, 25), now)).toBe("3 weeks ago");
    expect(formatAgo(at(3, 1), now)).toBe("2 months ago");
    expect(formatAgo(new Date(2025, 5, 1).getTime(), now)).toBe("1 year ago");
  });
});

test("formatBytes rounds to KB, MB or GB", () => {
  expect(formatBytes(1)).toBe("1 KB");
  expect(formatBytes(252_182)).toBe("252 KB");
  expect(formatBytes(48_400_000)).toBe("48 MB");
  expect(formatBytes(2_340_000_000)).toBe("2.3 GB");
});
