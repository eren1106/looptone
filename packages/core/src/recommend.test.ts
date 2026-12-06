import { expect, test } from "bun:test";
import { buildTaste, type Candidate, HALF_LIFE_MS, rank, type Signal } from "./recommend";
import type { Track, TrackId } from "./types";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

const song = (name: string, artist: string): Track => ({
  id: name.padEnd(11, "_") as TrackId,
  title: name,
  artists: [{ id: "", name: artist }],
  durationMs: 200_000,
  artworkUrl: "",
  kind: "official-audio",
});

const signal = (track: Track, kind: Signal["kind"], at = NOW - DAY): Signal => ({
  trackId: track.id,
  artists: track.artists,
  kind,
  at,
});

const from = (seed: string, ...tracks: Track[]): Candidate[] =>
  tracks.map((track) => ({ track, seed }));
const titles = (list: { track: Track }[]) => list.map((s) => s.track.title);

test("a song by a liked artist ranks above one by an artist the owner skips", () => {
  const taste = buildTaste(
    [signal(song("old1", "Mock Liked"), "like"), signal(song("old2", "Mock Skipped"), "skip")],
    NOW,
  );
  const ranked = rank(
    taste,
    from("Mock Seed", song("skipped", "Mock Skipped"), song("liked", "Mock Liked")),
    { now: NOW, limit: 10, newShare: 0 },
  );
  expect(titles(ranked)).toEqual(["liked", "skipped"]);
  expect(ranked[0]?.why).toBe("You often play Mock Liked");
});

test("older signals count less: a like from 60 days ago weighs a quarter", () => {
  const liked = song("liked", "Mock A");
  const fresh = buildTaste([signal(liked, "like", NOW)], NOW).tracks.get(liked.id);
  const old = buildTaste([signal(liked, "like", NOW - 2 * HALF_LIFE_MS)], NOW).tracks.get(liked.id);
  expect(fresh).toBeCloseTo(3);
  expect(old).toBeCloseTo(0.75);
});

test("a song marked Not for me is never suggested, and two from one artist block the artist", () => {
  const [a1, a2, a3] = [song("a1", "Mock A"), song("a2", "Mock A"), song("a3", "Mock A")];
  const b1 = song("b1", "Mock B");
  const once = buildTaste([signal(a1, "dislike")], NOW);
  // a3 stays, below b1: the dislike counts against its artist too.
  expect(titles(rank(once, from("Mock Seed", a1, a3, b1), { now: NOW, limit: 10 }))).toEqual([
    "b1",
    "a3",
  ]);
  const twice = buildTaste([signal(a1, "dislike"), signal(a2, "dislike")], NOW);
  expect(titles(rank(twice, from("Mock Seed", a3, b1), { now: NOW, limit: 10 }))).toEqual(["b1"]);
});

test("songs played recently are left out, and an artist gets at most 2 songs", () => {
  const recent = song("recent", "Mock B");
  const taste = buildTaste([signal(recent, "ended", NOW - 60_000)], NOW);
  const ranked = rank(
    taste,
    from("Mock Seed", recent, song("c1", "Mock C"), song("c2", "Mock C"), song("c3", "Mock C")),
    { now: NOW, limit: 10 },
  );
  expect(titles(ranked)).toEqual(["c1", "c2"]);
});

test("about 30% of a list goes to artists the owner does not play yet", () => {
  const knownArtists = ["K1", "K2", "K3", "K4", "K5", "K6", "K7", "K8", "K9", "K10"];
  const taste = buildTaste(
    knownArtists.map((name) => signal(song(`liked-${name}`, name), "like")),
    NOW,
  );
  const candidates = [
    ...knownArtists.map((name) => ({ track: song(`new-${name}`, name), seed: name })),
    ...["N1", "N2", "N3", "N4", "N5"].map((name) => ({ track: song(name, name), seed: "K1" })),
  ];
  const ranked = rank(taste, candidates, { now: NOW, limit: 10 });
  expect(ranked).toHaveLength(10);
  expect(ranked.filter((s) => s.track.title.startsWith("N"))).toHaveLength(3);
  expect(ranked.find((s) => s.track.title === "N1")?.why).toBe("Fans of K1 play this");
});

test("a picked artist counts as a like from day one, matched by id when the song credits a shorter name", () => {
  const picked = { id: "UCmockpicked", name: "模擬 - Mock Picked" };
  const credited = { ...song("picked", ""), artists: [{ id: picked.id, name: "Mock Picked" }] };
  const ranked = rank(
    buildTaste([], NOW, [picked]),
    from("Mock Seed", song("other", "Mock Other"), credited),
    { now: NOW, limit: 10, newShare: 0 },
  );
  expect(titles(ranked)).toEqual(["picked", "other"]);
  expect(ranked[0]?.why).toBe("You picked Mock Picked");
});
