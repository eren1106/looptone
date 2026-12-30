// Random presses on the player, thousands of them, and what must hold after each.

import { current, type Track, type TrackId } from "@looptone/core";
import * as fc from "fast-check";
import { expect, test } from "vitest";
import { initialPlayer, type PlayerAction, type PlayerState, playerReducer } from "./player";

let made = 0;
/** A new song each time, as the server's answers are: the player tells songs apart by object. */
const song = (name = `song${made++}`): Track => ({
  id: name.padEnd(11, "_") as TrackId,
  title: name,
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: 200_000,
  artworkUrl: "",
  kind: "official-audio",
});

const n = fc.nat(5);
const list = fc.array(fc.constant(0), { maxLength: 4 });
const songs = (l: readonly unknown[]) => l.map(() => song());

/** One press. It is made from the state it lands on, so that indexes and songs fit. */
const press: fc.Arbitrary<(s: PlayerState) => PlayerAction> = fc.oneof(
  fc.tuple(list, n, fc.boolean()).map(([l, start, loop]) => () => {
    return { type: "playNow", tracks: songs(l), start, loop } as const;
  }),
  list.map((l) => () => ({ type: "append", tracks: songs(l) }) as const),
  fc.tuple(list, n).map(([l, i]) => (s: PlayerState) => {
    return { type: "append", tracks: songs(l), at: s.queue.position + i } as const;
  }),
  fc.constantFrom("next", "ended", "playing").map((type) => () => ({ type }) as const),
  fc.nat(6000).map((positionMs) => () => ({ type: "previous", positionMs }) as const),
  n.map((i) => (s: PlayerState) => ({ type: "jumpTo", index: i + s.queue.position - 2 }) as const),
  // The queue panel offers to remove every song but the one that plays.
  fc.integer({ min: -3, max: 5 }).map((i) => (s: PlayerState) => {
    return { type: "remove", index: s.queue.position + (i || 1) } as const;
  }),
  fc.constant(() => ({ type: "clear" }) as const),
  fc.constant((s: PlayerState) => {
    return { type: "unclear", before: s } as const;
  }),
  fc.tuple(n, n).map(([i, j]) => (s: PlayerState) => {
    return { type: "move", from: s.queue.position + i, to: s.queue.position + j } as const;
  }),
  fc.constant(() => ({ type: "replaceCurrent", track: song(), fromMs: 0 }) as const),
  fc.boolean().map((on) => () => ({ type: "shuffle", on }) as const),
  fc.boolean().map((on) => () => ({ type: "autoplay", on }) as const),
  fc.constantFrom("off", "all", "one").map((repeat) => () => ({ type: "repeat", repeat }) as const),
  // An answer for a song the queue may no longer hold.
  fc.tuple(list, n).map(([l, i]) => (s: PlayerState) => {
    const suggestions = songs(l).map((track) => ({ track, why: "Mock reason" }));
    const after = s.queue.items[i]?.id ?? song("gone").id;
    return { type: "suggestions", after, suggestions } as const;
  }),
  list.map((l) => () => {
    const suggestions = songs(l).map((track) => ({ track, why: "Mock reason" }));
    return { type: "radio", seed: [song()], suggestions } as const;
  }),
  fc.constant((s: PlayerState) => {
    return { type: "streamFailed", track: current(s.queue) ?? song() } as const;
  }),
);

test("whatever is pressed, the player stays in one piece", () => {
  fc.assert(
    fc.property(fc.array(press, { maxLength: 60 }), (presses) => {
      let s = initialPlayer;
      for (const make of presses) {
        const before = s;
        const action = make(s);
        s = playerReducer(s, action);
        const { items, order, position } = s.queue;

        // Each song is in the play order once, and one of them is current.
        expect([...order].sort((a, b) => a - b)).toEqual(items.map((_, i) => i));
        expect(items.length === 0 ? position === -1 : current(s.queue) !== null).toBe(true);
        // The song the speakers were told to play is the one the queue says plays.
        if (s.cue.kind === "start") expect(s.cue.track).toBe(current(s.queue) as Track);
        // The user's own songs come before suggestions.
        const ahead = order.slice(position + 1).map((i) => s.suggested.has(items[i] as Track));
        expect(ahead).toEqual([...ahead].sort((a, b) => Number(a) - Number(b)));
        // A late answer never joins a list that loops, or one that never held its song.
        if (action.type === "suggestions") {
          const { queue } = before;
          const asked = queue.items.some((t) => t.id === action.after);
          if (queue.loop || queue.repeat === "all" || !asked) expect(s).toBe(before);
        }
      }
    }),
    { numRuns: 1500 },
  );
});
