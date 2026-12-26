import { expect, test } from "bun:test";
import type { SavedTrack, Track, TrackId } from "@looptone/core";
import * as fc from "fast-check";
import { createLikes } from "./likes";
import { createMoves } from "./moves";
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
 * The server keeps its songs with the screen's own code. The real one is held to the same rules by
 * the tests of apps/native/server/src/song_order.rs.
 */
function setup(likedAtFirst: readonly number[]) {
  let server = libraryReducer(initialLibrary, {
    type: "likes",
    likes: likedAtFirst.map((n) => ({ track: song(n), addedAt: n })),
  });
  /** The server went away for good: from then on it can't be read either. */
  let gone = false;
  let clock = 100;
  const requests: { handle?: (ok: boolean) => void; answer?: () => void }[] = [];
  function request<T>(work: () => T, kind: "load" | "read" | "write" = "write"): Promise<T> {
    return new Promise((resolve, reject) => {
      const r: (typeof requests)[number] = {
        handle: (ok) => {
          delete r.handle;
          if (kind === "load" || (kind === "read" ? !gone : ok)) {
            try {
              const value = work();
              r.answer = () => resolve(value);
            } catch (e) {
              r.answer = () => reject(e);
            }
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
  const find = (s: LibraryState, id: TrackId) => s.likes.find((l) => l.track.id === id) ?? null;
  const shown = (id: TrackId) => find(state, id);
  const read = (kind: "load" | "read") => writes.readAll(() => request(() => server.likes, kind));
  const reload = () =>
    void read("read").then(
      (likes) => dispatch({ type: "likes", likes }),
      () => {},
    );
  const write = createLikes({
    writes,
    shown,
    show: (trackId, saved) =>
      dispatch(saved ? { type: "like", saved } : { type: "unlike", trackId }),
    reload,
  });
  const messages: string[] = [];
  const move = createMoves({
    list: "liked",
    writes,
    notify: (text) => messages.push(text),
    show: (trackId, above) => dispatch({ type: "moveLike", trackId, above }),
    reload,
    send: (_, trackId, { above }) =>
      request(() => {
        if (!find(server, trackId) || (above && !find(server, above))) throw new Error("changed");
        server = libraryReducer(server, { type: "moveLike", trackId, above });
      }),
  });
  const like = (saved: SavedTrack) =>
    write(saved.track.id, saved, () =>
      request(() => {
        // Liking again keeps the first date.
        if (!find(server, saved.track.id)) server = libraryReducer(server, { type: "like", saved });
        return find(server, saved.track.id) as SavedTrack;
      }),
    );

  return {
    load: () => read("load").then((likes) => dispatch({ type: "loaded", likes, playlists: [] })),
    /** Press the heart: like the song, or take the like back. */
    press(n: number) {
      const { id } = song(n);
      if (shown(id))
        return write(id, null, () =>
          request(() => {
            server = libraryReducer(server, { type: "unlike", trackId: id });
            return null;
          }),
        );
      return like({ track: song(n), addedAt: ++clock });
    },
    /** Press Undo on the message about the song taken out, if there is one. */
    async undo(n: number) {
      const old = state.likePlaces.find((l) => l.removed && l.track.id === song(n).id);
      if (old) await like({ track: old.track, addedAt: old.addedAt });
    },
    move: (from: number, to: number) => {
      const count = state.likes.length;
      return move(
        state.likes.map((l) => l.track),
        from % count,
        to % count,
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
      gone = !ok;
      await settle();
      while (requests.length > 0) {
        this.handle(0, ok);
        this.answer(0);
        await settle();
      }
    },
    messages,
    screen: () => state.likes.map((l) => l.track.id),
    stored: () => server.likes.map((l) => l.track.id),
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

test("a move above a song just liked waits for the like", async () => {
  const app = setup([1, 2]);
  await Promise.all([app.load(), app.finish(true)]);
  const both = [app.press(3), app.move(2, 0)];
  await settle();
  // The latest request goes first, if both were sent.
  app.handle(1, true);
  await app.finish(true);
  await Promise.all(both);
  expect(app.messages).toEqual([]);
  expect(app.screen()).toEqual([song(2).id, song(3).id, song(1).id]);
  expect(app.stored()).toEqual(app.screen());
});

test("whatever is pressed and moved, late or refused, the list ends up as the server has it", async () => {
  const step = fc.oneof(
    {
      weight: 3,
      arbitrary: fc.record({ do: fc.constant("press"), at: fc.nat(2), ok: fc.boolean() }),
    },
    {
      weight: 1,
      arbitrary: fc.record({ do: fc.constant("undo"), at: fc.nat(2), ok: fc.boolean() }),
    },
    {
      weight: 3,
      arbitrary: fc.record({ do: fc.constant("move"), at: fc.nat(8), ok: fc.boolean() }),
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
  const liked = fc.uniqueArray(fc.nat(2));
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
          else if (s.do === "undo") all.push(app.undo(s.at));
          else if (s.do === "move") all.push(app.move(s.at, Math.floor(s.at / 3)));
          else if (s.do === "handle") app.handle(s.at, s.ok);
          else app.answer(s.at);
          await settle();
        }
        // What is still on its way goes through, or the server never comes back.
        await app.finish(back);
        await Promise.all(all);
        // The place of a song is the server's to say. Without it, the hearts are still right.
        if (back) expect(app.screen()).toEqual(app.stored());
        else expect(app.screen().sort()).toEqual(app.stored().sort());
      },
    ),
    { numRuns: 1500 },
  );
});
