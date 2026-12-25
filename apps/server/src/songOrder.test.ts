import { expect, test } from "bun:test";
import { moveItem, type Track, type TrackId, type VideoId } from "@looptone/core";
import * as fc from "fast-check";
import { openDatabase } from "./db";
import { createLibrary } from "./library";

const id = (n: number) => `video_${String(n).padStart(5, "0")}` as VideoId;
const song = (n: number): Track => ({
  id: id(n),
  title: `Mock Song ${n}`,
  artists: [],
  durationMs: 1000,
  artworkUrl: "",
  kind: "official-audio",
});

/** Liked songs `n` down to 1, the newest on top, and a clock that goes on by itself. */
function liked(n: number) {
  let t = 0;
  const library = createLibrary(openDatabase(":memory:"), () => ++t);
  for (let i = 1; i <= n; i++) library.like(song(i));
  const order = () => library.likes().map((l) => Number(l.track.id.slice(6)));
  return { library, order };
}

test("a moved song goes above the one named, or last, and new songs go on top", () => {
  const { library, order } = liked(4);
  expect(order()).toEqual([4, 3, 2, 1]);
  expect(library.order.move("liked", id(4), id(1))).toBe("moved");
  expect(order()).toEqual([3, 2, 4, 1]);
  expect(library.order.move("liked", id(3), null)).toBe("moved");
  expect(order()).toEqual([2, 4, 1, 3]);
  library.like(song(5));
  library.like(song(6));
  expect(order()).toEqual([6, 5, 2, 4, 1, 3]);
  expect(library.order.move("liked", id(6), id(4))).toBe("moved");
  expect(order()).toEqual([5, 2, 6, 4, 1, 3]);
});

test("a move that names a song outside the list changes nothing", () => {
  const { library, order } = liked(3);
  expect(library.order.move("liked", id(9), id(1))).toBe("not-found");
  expect(library.order.move("liked", id(1), id(9))).toBe("conflict");
  expect(library.order.move("liked", id(1), id(1))).toBe("conflict");
  expect(library.order.move("local", id(1), null)).toBe("not-found");
  expect(order()).toEqual([3, 2, 1]);
});

test("whatever is liked, removed, undone and moved, no other song changes its place", () => {
  const n = fc.integer({ min: 1, max: 8 });
  const step = fc.oneof(
    fc.record({ like: n }),
    fc.record({ unlike: n }),
    fc.record({ undo: n }),
    fc.record({ from: fc.nat(), to: fc.nat() }),
  );
  fc.assert(
    fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
      const { library, order } = liked(5);
      const removed = new Map<number, number>();
      for (const s of steps) {
        const before = order();
        if ("like" in s) {
          library.like(song(s.like));
          expect(order()).toEqual(before.includes(s.like) ? before : [s.like, ...before]);
        } else if ("unlike" in s) {
          const saved = library.likes().find((l) => l.track.id === id(s.unlike));
          library.unlike(id(s.unlike));
          expect(order()).toEqual(before.filter((x) => x !== s.unlike));
          if (!saved) continue;
          // An undo at once puts everything back.
          library.like(song(s.unlike), saved.addedAt);
          expect(order()).toEqual(before);
          library.unlike(id(s.unlike));
          removed.set(s.unlike, saved.addedAt);
        } else if ("undo" in s) {
          if (before.includes(s.undo)) continue;
          library.like(song(s.undo), removed.get(s.undo) ?? 0);
          expect(order().filter((x) => x !== s.undo)).toEqual(before);
        } else if (before.length > 0) {
          const [from, to] = [s.from % before.length, s.to % before.length];
          const wanted = moveItem(before, from, to);
          const below = wanted[to + 1];
          const above: TrackId | null = below === undefined ? null : id(below);
          expect(library.order.move("liked", id(before[from] as number), above)).toBe("moved");
          expect(order()).toEqual(wanted);
        }
      }
      library.close();
    }),
  );
});

test("a move writes only the places between the old and the new one", () => {
  const db = openDatabase(":memory:");
  const library = createLibrary(db);
  for (let i = 1; i <= 100; i++) library.like(song(i), i);
  library.order.move("liked", id(50), id(49));
  const writes = () => (db.query("SELECT total_changes() AS n").get() as { n: number }).n;
  library.order.move("liked", id(50), null);
  const before = writes();
  library.order.move("liked", id(100), id(98));
  expect(writes() - before).toBe(2);
});
