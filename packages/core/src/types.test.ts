import { expect, test } from "bun:test";
import {
  isLocalId,
  parseLocalId,
  parseTastePicks,
  parseTrack,
  parseTrackId,
  parseVideoId,
  type Track,
  type TrackId,
  videoIdOf,
} from "./types";

test("parseVideoId accepts an 11-character YouTube id", () => {
  expect<string | null>(parseVideoId("jNQXAC9IVRw")).toBe("jNQXAC9IVRw");
  expect<string | null>(parseVideoId("a_b-c_d-e_f")).toBe("a_b-c_d-e_f");
});

test("parseVideoId rejects other shapes", () => {
  for (const bad of ["", "short", "jNQXAC9IVRw1", "jNQXAC9IV w", "https://youtu.be/x"]) {
    expect(parseVideoId(bad)).toBeNull();
  }
});

const LOCAL = "local:0123456789abcdef";

test("parseLocalId accepts local: and 16 hex digits, nothing else", () => {
  expect<string | null>(parseLocalId(LOCAL)).toBe(LOCAL);
  for (const bad of [
    "local:",
    "local:0123456789ABCDEF",
    "local:0123456789abcde",
    "x:0123456789abcdef",
  ])
    expect(parseLocalId(bad)).toBeNull();
  expect(parseLocalId("jNQXAC9IVRw")).toBeNull();
});

test("a track id is a video id or a local id, and says which", () => {
  const video = parseTrackId("jNQXAC9IVRw") as TrackId;
  const local = parseTrackId(LOCAL) as TrackId;
  expect(isLocalId(video)).toBe(false);
  expect(isLocalId(local)).toBe(true);
  expect<string | null>(videoIdOf(video)).toBe("jNQXAC9IVRw");
  expect(videoIdOf(local)).toBeNull();
  expect(parseTrackId("local:nothex")).toBeNull();
  expect(parseTrackId("")).toBeNull();
});

const valid = {
  id: "jNQXAC9IVRw",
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

test("parseTrack accepts a local file with its cover served by Looptone", () => {
  const local = {
    ...valid,
    id: LOCAL,
    kind: "local-file",
    artworkUrl: `/api/local/${LOCAL}/cover`,
  };
  expect(parseTrack(local)).toEqual({ ...local, durationMs: 200_000 } as Track);
});

test("parseTrack rejects every malformed field", () => {
  const bad: Record<string, unknown>[] = [
    { id: "nope" },
    { id: undefined, videoId: "jNQXAC9IVRw" },
    { title: 7 },
    { artists: "Mock Artist" },
    { artists: [{ name: "No id" }] },
    { album: { id: "", name: "No id" } },
    { durationMs: -1 },
    { durationMs: Number.POSITIVE_INFINITY },
    { artworkUrl: "javascript:alert(1)" },
    { artworkUrl: "//evil.test/art.jpg" },
    { kind: "remix" },
    // A YouTube song is never a local file, and a local file is never a YouTube upload.
    { kind: "local-file" },
    { id: LOCAL },
  ];
  for (const patch of bad) expect(parseTrack({ ...valid, ...patch })).toBeNull();
  expect(parseTrack(null)).toBeNull();
  expect(parseTrack([valid])).toBeNull();
});

test("parseTastePicks keeps known languages and each artist once", () => {
  const artist = { id: "UCmock", name: "Mock Artist", artworkUrl: "" };
  expect(
    parseTastePicks({ languages: ["mandarin", "mandarin"], artists: [artist, artist] }),
  ).toEqual({ languages: ["mandarin"], artists: [artist] });
});

test("parseTastePicks refuses an unknown language, an artist with no id, or a picture that is not a web address", () => {
  const artist = { id: "UCmock", name: "Mock Artist", artworkUrl: "" };
  for (const bad of [
    null,
    { languages: ["klingon"], artists: [] },
    { languages: [], artists: [{ ...artist, id: "" }] },
    { languages: [], artists: [{ ...artist, artworkUrl: "javascript:alert(1)" }] },
  ])
    expect(parseTastePicks(bad)).toBeNull();
});
