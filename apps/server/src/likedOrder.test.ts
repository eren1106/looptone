// The screen shows a like or a move before the server has it, so both must make the same edit.
import { expect, test } from "bun:test";
import type { Track, TrackId } from "@looptone/core";
import * as fc from "fast-check";
import {
  initialLibrary,
  type LibraryAction,
  type LibraryState,
  libraryReducer,
} from "../../ui/src/library/state";
import { openDatabase } from "./db";
import { createLibrary } from "./library";

const song = (n: number): Track => ({
  id: `video_${String(n).padStart(5, "0")}` as TrackId,
  title: `Mock Song ${n}`,
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: n * 1000,
  artworkUrl: "",
  kind: "official-audio",
});

const n = fc.nat(7);
const steps = fc.oneof(
  fc.record({ like: n }),
  fc.record({ unlike: n }),
  fc.record({ undo: n }),
  fc.record({ move: fc.nat(), above: fc.nat() }),
);

test("the order on screen is the order the server stores", () => {
  fc.assert(
    fc.property(fc.nat(6), fc.array(steps, { maxLength: 30 }), (first, list) => {
      const db = openDatabase(":memory:");
      let clock = 0;
      const library = createLibrary(db, () => ++clock);
      for (let i = 0; i < first; i++) library.like(song(i));
      let screen: LibraryState = libraryReducer(initialLibrary, {
        type: "likes",
        likes: library.likes(),
      });
      const show = (action: LibraryAction) => {
        screen = libraryReducer(screen, action);
      };
      /** Songs a move has given a place. */
      const placed = new Set<TrackId>();
      for (const step of list) {
        const ids = screen.likes.map((l) => l.track.id);
        if ("like" in step) show({ type: "like", saved: library.like(song(step.like)) });
        else if ("unlike" in step) {
          const trackId = song(step.unlike).id;
          library.unlike(trackId);
          show({ type: "unlike", trackId });
        } else if ("undo" in step) {
          const { track, id } = { track: song(step.undo), id: song(step.undo).id };
          const old = screen.likePlaces.find((l) => l.removed && l.track.id === id);
          // A new song that is out of the list during a move gets no place from it, so an undo
          // puts it with the new songs, on top.
          if (!old || (placed.size > 0 && !placed.has(id))) continue;
          show({ type: "like", saved: library.like(track, old.addedAt) });
        } else if (ids.length > 0) {
          const trackId = ids[step.move % ids.length] as TrackId;
          const above = [...ids.filter((id) => id !== trackId), null][step.above % ids.length];
          if (above === undefined) continue;
          expect(library.order.move("liked", trackId, above)).toBe("moved");
          show({ type: "moveLike", trackId, above });
          for (const id of ids) placed.add(id);
        }
        expect(screen.likes).toEqual(library.likes());
      }
      library.close();
      db.close();
    }),
    { numRuns: 300 },
  );
});
