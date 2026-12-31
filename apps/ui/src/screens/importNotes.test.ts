import type { ImportPreview, Track, TrackId } from "@looptone/core";
import { expect, test } from "vitest";
import { importNotes } from "./importNotes";

const song = (n: number): Track => ({
  id: `mock_${String(n).padStart(6, "0")}` as TrackId,
  title: `Mock Song ${n}`,
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: 1000,
  artworkUrl: "",
  kind: "official-audio",
});

const preview = (swaps: number, skipped: number, duplicates: number): ImportPreview => ({
  youtubePlaylistId: "PLmock",
  name: "Mock",
  tracks: [],
  sourceTracks: [],
  durationMs: 0,
  swaps: Array.from({ length: swaps }, (_, i) => ({ from: song(i), to: song(i + 100) })),
  skipped,
  duplicates,
});

test("a clean import has no notes", () => {
  expect(importNotes(preview(0, 0, 0))).toEqual({});
});

test("each note counts in words that fit one or many", () => {
  expect(importNotes(preview(1, 1, 1))).toEqual({
    swapped: "We swapped 1 music video for the official audio.",
    skipped: "1 song was skipped: deleted or blocked.",
    duplicates: "1 song was in the playlist twice, so we kept one copy.",
  });
  expect(importNotes(preview(12, 3, 2))).toEqual({
    swapped: "We swapped 12 music videos for the official audio.",
    skipped: "3 songs were skipped: deleted or blocked.",
    duplicates: "2 songs were in the playlist twice, so we kept one copy.",
  });
});
