import { expect, test } from "bun:test";
import type { Track, VideoId } from "@looptone/core";
import { suggestions } from "./suggest";

const song = (n: number) =>
  ({ videoId: `video_${String(n).padStart(5, "0")}` as VideoId, title: `Mock Song ${n}` }) as Track;
const songs = (...ns: number[]) => ns.map(song);

test("recent plays come first, then liked songs, each song once", () => {
  const rows = suggestions(songs(1, 2), songs(2, 3), new Set());
  expect(rows.map((r) => [r.track.videoId, r.why])).toEqual([
    [song(1).videoId, "Played recently"],
    [song(2).videoId, "Played recently"],
    [song(3).videoId, "In your liked songs"],
  ]);
});

test("songs already in the playlist are not suggested", () => {
  const rows = suggestions(songs(1, 2), songs(3), new Set([song(2).videoId, song(3).videoId]));
  expect(rows.map((r) => r.track.videoId)).toEqual([song(1).videoId]);
});

test("at most eight songs are suggested", () => {
  const many = Array.from({ length: 12 }, (_, i) => song(i));
  expect(suggestions(many, many, new Set())).toHaveLength(8);
});
