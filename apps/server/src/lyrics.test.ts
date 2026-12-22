import { afterEach, expect, spyOn, test } from "bun:test";
import { type LrclibRecord, parseLrc, type Track, type VideoId } from "@looptone/core";
import * as fc from "fast-check";
import { createLyrics, LRCLIB_SEARCH_URL, RECHECK_MS, SYNC_TOLERANCE_S } from "./lyrics";
import { memoryLibrary, removeTemps } from "./testing";

afterEach(removeTemps);

const ID = "video_00001" as VideoId;
const song = (seconds: number): Track => ({
  id: ID,
  title: "Mock Song (Official Video)",
  artists: [{ id: "UC1", name: "Mock Artist" }],
  album: { id: "MPRE1", name: "Mock Album" },
  durationMs: seconds * 1000,
  artworkUrl: "",
  kind: "music-video",
});

type Found = Partial<LrclibRecord> & { duration?: number };

/** LRCLIB with nothing under the exact length, and `found` for a search. */
function setup(track: Track, found: Found[] | (() => Response | Promise<Response>)) {
  const { db, library } = memoryLibrary();
  library.saveTracks([track]);
  const asked: URL[] = [];
  let time = 1_000;
  const lyrics = createLyrics({
    db,
    library,
    catalog: { song: async () => track },
    now: () => time,
    fetch: (async (url: string) => {
      asked.push(new URL(url));
      if (typeof found === "function") return found();
      return url.startsWith(LRCLIB_SEARCH_URL)
        ? Response.json(found)
        : new Response(null, { status: 404 });
    }) as unknown as typeof fetch,
  });
  return { lyrics, asked, wait: (ms: number) => (time += ms) };
}

const synced = (n: number) => `[00:01.00]Synced ${n}`;
const plain = (n: number) => `Plain ${n}`;

test("a longer music video gets the closest song's words, timed only when they would fit", async () => {
  const record = fc.record({
    duration: fc.integer({ min: 100, max: 400 }),
    synced: fc.boolean(),
    plain: fc.boolean(),
  });
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 100, max: 400 }),
      fc.array(record, { maxLength: 6 }),
      async (seconds, records) => {
        const { lyrics } = setup(
          song(seconds),
          records.map((r, n) => ({
            duration: r.duration,
            instrumental: false,
            syncedLyrics: r.synced ? synced(n) : null,
            plainLyrics: r.plain ? plain(n) : null,
          })),
        );
        const got = await lyrics.get(ID);
        const off = (n: number) => Math.abs((records[n]?.duration ?? 0) - seconds);
        const all = records.map((r, n) => ({ ...r, n }));
        const timed = all.filter((r) => r.synced && off(r.n) <= SYNC_TOLERANCE_S);
        const wordy = all.filter((r) => r.plain);
        if (timed.length > 0) {
          const closest = Math.min(...timed.map((r) => off(r.n)));
          const right = timed.filter((r) => off(r.n) === closest).map((r) => synced(r.n));
          expect(got.kind).toBe("synced");
          expect(right.map((text) => parseLrc(text))).toContainEqual(
            (got as unknown as { lines: never }).lines,
          );
        } else if (wordy.length > 0) {
          const closest = Math.min(...wordy.map((r) => off(r.n)));
          const right = wordy.filter((r) => off(r.n) === closest).map((r) => [plain(r.n)]);
          expect(got.kind).toBe("plain");
          expect(right).toContainEqual((got as { lines: string[] }).lines);
        } else expect(got).toEqual({ kind: "none" });
      },
    ),
  );
});

test("one search answers everybody who asks, and the answer is kept", async () => {
  const { lyrics, asked } = setup(song(200), [
    { duration: 200, syncedLyrics: synced(1), plainLyrics: plain(1) },
  ]);
  const both = await Promise.all([lyrics.get(ID), lyrics.get(ID)]);
  expect(both[0]).toEqual(both[1] as never);
  // The exact length with the album, without it, then the search.
  expect(asked).toHaveLength(3);
  expect((await lyrics.get(ID)).kind).toBe("synced");
  expect(asked).toHaveLength(3);
});

test("a song without lyrics is asked about again after a day, not on every play", async () => {
  const { lyrics, asked, wait } = setup(song(200), []);
  expect(await lyrics.get(ID)).toEqual({ kind: "none" });
  const first = asked.length;
  wait(RECHECK_MS - 1);
  await lyrics.get(ID);
  expect(asked).toHaveLength(first);
  wait(1);
  await lyrics.get(ID);
  expect(asked.length).toBeGreaterThan(first);
});

test("no connection says so and is not remembered; an error at LRCLIB reads as no lyrics", async () => {
  let answer: () => Response = () => {
    throw new TypeError("mock: no network");
  };
  const { lyrics } = setup(song(200), () => answer());
  expect(await lyrics.get(ID)).toEqual({ kind: "offline" });
  const quiet = spyOn(console, "warn").mockImplementation(() => {});
  answer = () => new Response("mock", { status: 500 });
  expect(await lyrics.get(ID)).toEqual({ kind: "none" });
  quiet.mockRestore();
  answer = () => Response.json({ syncedLyrics: synced(1) });
  expect((await lyrics.get(ID)).kind).toBe("synced");
});
