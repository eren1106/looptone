import { expect, test } from "bun:test";
import type { Track, VideoId } from "@looptone/core";
import { matchesName, matchesSong } from "./find";

const track: Track = {
  videoId: "video_00001" as VideoId,
  title: "Café Mock Song",
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: 1000,
  artworkUrl: "",
  kind: "official-audio",
};

test("a song matches on its title or its artist, in any case and without accents", () => {
  expect(matchesSong(track, "cafe")).toBe(true);
  expect(matchesSong(track, "MOCK artist")).toBe(true);
  expect(matchesSong(track, "song mock")).toBe(true);
  expect(matchesSong(track, "other")).toBe(false);
});

test("an empty search matches every song and every playlist", () => {
  expect(matchesSong(track, "  ")).toBe(true);
  expect(matchesName("Mock Mix", "")).toBe(true);
});

test("a playlist matches when its name holds every typed word", () => {
  expect(matchesName("Late Night Mock Mix", "night mix")).toBe(true);
  expect(matchesName("Late Night Mock Mix", "morning")).toBe(false);
});
