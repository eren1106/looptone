import { expect, test } from "bun:test";
import type { Track, TrackId } from "@looptone/core";
import { suggestions } from "./suggest";

const song = (n: number) =>
  ({ id: `video_${String(n).padStart(5, "0")}` as TrackId, title: `Mock Song ${n}` }) as Track;
const songs = (...ns: number[]) => ns.map(song);

test("recent plays come first, then liked songs, each song once", () => {
  const rows = suggestions(songs(1, 2), songs(2, 3), new Set());
  expect(rows.map((r) => [r.track.id, r.why])).toEqual([
    [song(1).id, "Played recently"],
    [song(2).id, "Played recently"],
    [song(3).id, "In your liked songs"],
  ]);
});

test("songs already in the playlist are not suggested", () => {
  const rows = suggestions(songs(1, 2), songs(3), new Set([song(2).id, song(3).id]));
  expect(rows.map((r) => r.track.id)).toEqual([song(1).id]);
});

test("at most eight songs are suggested", () => {
  const many = Array.from({ length: 12 }, (_, i) => song(i));
  expect(suggestions(many, many, new Set())).toHaveLength(8);
});
