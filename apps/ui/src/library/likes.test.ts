import { expect, test } from "bun:test";
import type { SavedTrack, Track, TrackId } from "@looptone/core";
import * as fc from "fast-check";
import { createLikes } from "./likes";
import { initialLibrary, type LibraryAction, type LibraryState, libraryReducer } from "./state";
import { createWrites } from "./writes";

const song = (n: number): Track => ({
  id: `video_${String(n).padStart(5, "0")}` as TrackId,
  title: `Mock Song ${n}`,
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: 1000,
  artworkUrl: "",
  kind: "official-audio",
});

/** Let every promise that can settle do so. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * The screen's library against a server the test runs by hand. Each request waits twice: until the
 * server handles it, and until its answer arrives, so answers can come late and out of order.
 */
function setup(likedAtFirst: readonly number[]) {
  const server = new Map<TrackId, SavedTrack>(
    likedAtFirst.map((n) => [song(n).id, { track: song(n), addedAt: n }]),
  );
  const requests: { handle?: (ok: boolean) => void; answer?: () => void }[] = [];
  function request<T>(work: () => T, canFail = true): Promise<T> {
    return new Promise((resolve, reject) => {
      const r: (typeof requests)[number] = {
        handle: (ok) => {
          delete r.handle;
          if (ok || !canFail) {
            const value = work();
            r.answer = () => resolve(value);
          } else r.answer = () => reject(new Error("offline"));
        },
      };
      requests.push(r);
    });
  }

  let state: LibraryState = initialLibrary;
  const dispatch = (a: LibraryAction) => {
    state = libraryReducer(state, a);
  };
  const writes = createWrites();
  const shown = (id: TrackId) => state.likes.find((l) => l.track.id === id) ?? null;
  const write = createLikes({
    writes,
    shown,
    show: (trackId, saved) =>
      dispatch(saved ? { type: "like", saved } : { type: "unlike", trackId }),
  });

  return {
    load: () =>
      writes
        .readAll(() => request(() => [...server.values()], false))
        .then((likes) => dispatch({ type: "loaded", likes, playlists: [] })),
    /** Press the heart: like the song, or take the like back. */
    press(n: number) {
      const { id } = song(n);
      if (shown(id))
        return write(id, null, () =>
          request(() => {
            server.delete(id);
            return null;
          }),
        );
      const saved = { track: song(n), addedAt: 100 + n };
      return write(id, saved, () =>
        request(() => {
          // Liking again keeps the first date.
          if (!server.has(id)) server.set(id, saved);
          return server.get(id) as SavedTrack;
        }),
      );
    },
    handle: (at: number, ok: boolean) => {
      const waiting = requests.filter((r) => r.handle);
      waiting[at % waiting.length]?.handle?.(ok);
    },
    answer: (at: number) => {
      const ready = requests.filter((r) => r.answer);
      const r = ready[at % ready.length];
      if (!r) return;
      r.answer?.();
      requests.splice(requests.indexOf(r), 1);
    },
    /** Let the server handle and answer every request, those that follow from an answer included. */
    async finish(ok: boolean): Promise<void> {
      await settle();
      while (requests.length > 0) {
        this.handle(0, ok);
        this.answer(0);
        await settle();
      }
    },
    screen: () => state.likes.map((l) => l.track.id).sort(),
    stored: () => [...server.keys()].sort(),
  };
}

test("a like taken back while the server is down leaves the heart empty", async () => {
  const app = setup([]);
  const liking = app.press(1);
  const unliking = app.press(1);
  await app.finish(false);
  expect([await liking, await unliking]).toEqual([null, false]);
  expect(app.screen()).toEqual([]);
});

test("a like made while the library loads stays on screen", async () => {
  const app = setup([]);
  const loading = app.load();
  await settle();
  app.handle(0, true); // The server reads the library, still without the like.
  const liking = app.press(1);
  await settle();
  // The like is saved and answered first. Then the library comes in, still without it.
  app.handle(0, true);
  app.answer(1);
  await settle();
  app.answer(0);
  await app.finish(true);
  await Promise.all([loading, liking]);
  expect(app.screen()).toEqual([song(1).id]);
});

test("whatever is pressed, late or refused, the hearts end up as the server has them", async () => {
  const step = fc.oneof(
    {
      weight: 3,
      arbitrary: fc.record({ do: fc.constant("press"), at: fc.nat(1), ok: fc.boolean() }),
    },
    {
      weight: 4,
      arbitrary: fc.record({ do: fc.constant("handle"), at: fc.nat(3), ok: fc.boolean() }),
    },
    {
      weight: 4,
      arbitrary: fc.record({ do: fc.constant("answer"), at: fc.nat(3), ok: fc.boolean() }),
    },
  );
  const liked = fc.uniqueArray(fc.nat(1));
  await fc.assert(
    fc.asyncProperty(
      liked,
      fc.array(step, { maxLength: 25 }),
      fc.boolean(),
      async (atFirst, steps, back) => {
        const app = setup(atFirst);
        const all: Promise<unknown>[] = [app.load()];
        await settle();
        for (const s of steps) {
          if (s.do === "press") all.push(app.press(s.at));
          else if (s.do === "handle") app.handle(s.at, s.ok);
          else app.answer(s.at);
          await settle();
        }
        // What is still on its way goes through, or the server never comes back.
        await app.finish(back);
        await Promise.all(all);
        expect(app.screen()).toEqual(app.stored());
      },
    ),
    { numRuns: 1500 },
  );
});
