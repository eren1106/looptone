import { expect, test } from "bun:test";
import { parseTrack, parseVideoId, type Track } from "./types";

test("parseVideoId accepts an 11-character YouTube id", () => {
  expect<string | null>(parseVideoId("jNQXAC9IVRw")).toBe("jNQXAC9IVRw");
  expect<string | null>(parseVideoId("a_b-c_d-e_f")).toBe("a_b-c_d-e_f");
});

test("parseVideoId rejects other shapes", () => {
  for (const bad of ["", "short", "jNQXAC9IVRw1", "jNQXAC9IV w", "https://youtu.be/x"]) {
    expect(parseVideoId(bad)).toBeNull();
  }
});

const valid = {
  videoId: "jNQXAC9IVRw",
  title: "Mock Song",
  artists: [{ id: "UC1", name: "Mock Artist" }],
  album: { id: "MPRE1", name: "Mock Album" },
  durationMs: 200_000.4,
  artworkUrl: "https://example.test/art.jpg",
  kind: "official-audio",
};

test("parseTrack returns a clean Track and drops unknown fields", () => {
  const track = parseTrack({ ...valid, extra: "x", artists: [{ id: "", name: "B", x: 1 }] });
  expect(track).toEqual({
    ...valid,
    artists: [{ id: "", name: "B" }],
    durationMs: 200_000,
  } as Track);
});

test("parseTrack accepts a song with no album and no artwork", () => {
  const { album: _, ...rest } = valid;
  expect(parseTrack({ ...rest, artworkUrl: "" })?.album).toBeUndefined();
});

test("parseTrack rejects every malformed field", () => {
  const bad: Record<string, unknown>[] = [
    { videoId: "nope" },
    { title: 7 },
    { artists: "Mock Artist" },
    { artists: [{ name: "No id" }] },
    { album: { id: "", name: "No id" } },
    { durationMs: -1 },
    { durationMs: Number.POSITIVE_INFINITY },
    { artworkUrl: "javascript:alert(1)" },
    { kind: "remix" },
  ];
  for (const patch of bad) expect(parseTrack({ ...valid, ...patch })).toBeNull();
  expect(parseTrack(null)).toBeNull();
  expect(parseTrack([valid])).toBeNull();
});
