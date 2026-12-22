import { expect, test } from "bun:test";
import type { Track, TrackId } from "@looptone/core";
import * as fc from "fast-check";
import { openDatabase } from "./db";
import { createLibrary } from "./library";
import { createPlayLog, isCounted } from "./plays";

const song = (n: number): Track => ({
  id: `video_${String(n).padStart(5, "0")}` as TrackId,
  title: `Mock Song ${n}`,
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: 180_000,
  artworkUrl: "",
  kind: "official-audio",
});

/** One report of a listen. Few ids and times, so that reports repeat, come late and share a time. */
const report = fc.record({
  play: fc.nat(7),
  msListened: fc.constantFrom(0, 10_000, 29_999, 30_000, 90_000),
  ended: fc.boolean(),
});

test("plays kept in memory always match the plays on disk", () => {
  const setup = fc.record({
    startedAt: fc.array(fc.nat(4), { minLength: 8, maxLength: 8 }),
    songOf: fc.array(fc.nat(2), { minLength: 8, maxLength: 8 }),
    reports: fc.array(report, { maxLength: 25 }),
    askedAfter: fc.nat(25),
  });
  fc.assert(
    fc.property(setup, ({ startedAt, songOf, reports, askedAfter }) => {
      const db = openDatabase(":memory:");
      const library = createLibrary(db);
      for (const [i, r] of reports.entries()) {
        // From here on every play reaches the log one by one.
        if (i === askedAfter) library.plays.all();
        library.recordPlay(`play-000${r.play}`, {
          track: song(songOf[r.play] ?? 0),
          playedAt: startedAt[r.play] ?? 0,
          msListened: r.msListened,
          positionMs: 0,
          ended: r.ended,
        });
      }
      const onDisk = createPlayLog(db);
      const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
      expect([...library.plays.all()].sort(byId)).toEqual([...onDisk.all()].sort(byId));
      expect(library.plays.all().map((l) => l.playedAt)).toEqual(
        onDisk.all().map((l) => l.playedAt),
      );
      expect(new Map(library.plays.songs())).toEqual(new Map(onDisk.songs()));

      // And the two ways to look at them agree with a plain look at every listen.
      for (const [from, to] of [
        [0, 2],
        [1, 4],
        [2, 2],
      ] as const)
        expect(library.plays.between(from, to)).toEqual(
          library.plays.all().filter((l) => l.playedAt >= from && l.playedAt < to),
        );
      for (const [id, s] of library.plays.songs()) {
        const at = library.plays.all().filter((l) => l.trackId === id && isCounted(l));
        const times = at.map((l) => l.playedAt);
        expect(s).toEqual({
          plays: at.length,
          first: Math.min(...times),
          last: Math.max(...times),
        });
      }
      onDisk.close();
      library.close();
      db.close();
    }),
  );
});
