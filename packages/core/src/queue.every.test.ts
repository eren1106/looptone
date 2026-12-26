// Every queue of up to MAX songs, every setting, every button: not samples, all of them. Each step
// is checked against a plain list of songs and a finger on the one that plays. Every state a step
// can lead to (of up to MAX songs) is itself in the set, so the rules hold after any number of steps.
import { expect, test } from "bun:test";
import {
  append,
  appendAutoplay,
  current,
  ended,
  jumpTo,
  move,
  needsAutoplay,
  next,
  playNow,
  previous,
  type Queue,
  RESTART_AFTER_MS,
  type Repeat,
  remove,
  replaceCurrent,
  type Step,
  setShuffle,
  upcoming,
} from "./queue";
import type { Track, VideoId } from "./types";

const MAX = 5;

const song = (name: string): Track => ({
  id: name.padEnd(11, "_") as VideoId,
  title: name,
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: 180_000,
  artworkUrl: "",
  kind: "official-audio",
});
const SONGS = ["a", "b", "c", "d", "e"].map(song);
const [X, Y] = [song("x"), song("y")] as [Track, Track];

function permutations(n: number): number[][] {
  if (n === 0) return [[]];
  return permutations(n - 1).flatMap((p) =>
    Array.from({ length: n }, (_, at) => [...p.slice(0, at), n - 1, ...p.slice(at)]),
  );
}

/** Every way shuffling `n` songs can fall, as the random numbers that lead there. */
function deals(n: number): number[][] {
  let out: number[][] = [[]];
  for (let i = n - 1; i > 0; i--)
    out = out.flatMap((d) => Array.from({ length: i + 1 }, (_, j) => [...d, (j + 0.5) / (i + 1)]));
  return out;
}
const dealt = (deal: readonly number[]) => {
  let at = 0;
  return () => deal[at++] ?? 0;
};

function* everyQueue(): Generator<Queue> {
  const flags = [false, true];
  for (let n = 0; n <= MAX; n++)
    for (const order of permutations(n))
      for (let position = n === 0 ? -1 : 0; position < n; position++)
        for (const shuffle of flags)
          for (const repeat of ["off", "all", "one"] satisfies Repeat[])
            for (const autoplay of flags)
              for (const loop of flags)
                yield {
                  items: SONGS.slice(0, n),
                  order,
                  position,
                  shuffle,
                  repeat,
                  autoplay,
                  loop,
                };
}

/** The songs in play order, the one that plays in brackets: "a [c] b". */
const show = (q: Queue) =>
  q.order
    .map((i, at) => (at === q.position ? `[${q.items[i]?.title}]` : q.items[i]?.title))
    .join(" ");
const list = (names: readonly string[], at: number) =>
  names.map((name, i) => (i === at ? `[${name}]` : name)).join(" ");

function same(what: string, from: Queue, got: unknown, want: unknown): void {
  if (got !== want)
    throw new Error(
      `${what} on "${show(from)}" ${JSON.stringify(from)}\n got ${got}\nwant ${want}`,
    );
}

/** The shape every queue keeps: each song once in the play order, and a finger that points at one. */
function sound(what: string, from: Queue, q: Queue): void {
  const whole =
    q.order.length === q.items.length &&
    new Set(q.order).size === q.order.length &&
    q.order.every((i) => q.items[i] !== undefined);
  same(`${what}: every song once in the play order`, from, whole, true);
  same(
    `${what}: a song is current`,
    from,
    q.items.length === 0 ? q.position : !!current(q),
    q.items.length === 0 ? -1 : true,
  );
}

test(`every step on every queue of up to ${MAX} songs does what it says`, () => {
  let queues = 0;
  for (const q of everyQueue()) {
    queues++;
    const names = q.order.map((i) => (q.items[i] as Track).title);
    const n = names.length;
    const p = q.position;
    const wraps = q.repeat === "all" || q.loop;
    const check = (what: string, got: Queue, want: string) => {
      sound(what, q, got);
      same(what, q, show(got), want);
    };
    const checkStep = (what: string, got: Step, at: number, play: Step["play"]) => {
      check(what, got.queue, list(names, at));
      same(what, q, got.play, play);
    };

    // Next, the end of a song, previous.
    const onward: [number, Step["play"]] =
      n === 0 ? [p, "stop"] : p < n - 1 ? [p + 1, "track"] : wraps ? [0, "track"] : [p, "stop"];
    checkStep("next", next(q), ...onward);
    checkStep(
      "ended",
      ended(q),
      ...(q.repeat === "one" && n > 0 ? ([p, "restart"] satisfies typeof onward) : onward),
    );
    const back: [number, Step["play"]] =
      n === 0 ? [p, "stop"] : p > 0 ? [p - 1, "track"] : wraps ? [n - 1, "track"] : [p, "restart"];
    checkStep("previous", previous(q, RESTART_AFTER_MS), ...back);
    checkStep("previous, late", previous(q, RESTART_AFTER_MS + 1), p, n === 0 ? "stop" : "restart");

    for (let i = -1; i <= n; i++) {
      const inside = i >= 0 && i < n;
      checkStep(`jump to ${i}`, jumpTo(q, i), inside ? i : p, inside ? "track" : "stop");
      const left = names.filter((_, at) => at !== i);
      check(
        `remove ${i}`,
        remove(q, i),
        list(left, inside && i < p ? p - 1 : Math.min(p, left.length - 1)),
      );
      for (let to = -1; to <= n; to++) {
        const moved = [...names];
        if (inside && to >= 0 && to < n) moved.splice(to, 0, ...moved.splice(i, 1));
        check(`move ${i} to ${to}`, move(q, i, to), list(moved, moved.indexOf(names[p] ?? "")));
      }
    }

    // New songs.
    const first = Math.max(p, 0);
    check("append", append(q, [X, Y]), list([...names, "x", "y"], first));
    check("append nothing", append(q, []), show(q));
    const offered = [...(q.items[0] ? [q.items[0]] : []), X, X];
    check(
      "suggestions already queued are left out",
      appendAutoplay(q, offered),
      list([...names, "x"], first),
    );
    check(
      "replace",
      replaceCurrent(q, X),
      list(
        names.map((s, i) => (i === p ? "x" : s)),
        p,
      ),
    );

    // Shuffle: on and off, whatever the cards say.
    if (q.shuffle) {
      const added = q.items.map((t) => t.title);
      const at = n === 0 ? -1 : added.indexOf(names[p] as string);
      check("shuffle off", setShuffle(q, false), list(added, at));
    } else if (q.repeat === "off" && q.autoplay && !q.loop) {
      const seen = new Set<string>();
      for (const deal of deals(n === 0 ? 0 : n - 1)) {
        const on = setShuffle(q, true, dealt(deal));
        sound("shuffle on", q, on);
        same("shuffle on keeps the song", q, current(on)?.title, current(q)?.title);
        same("shuffle on starts from it", q, on.position, n === 0 ? -1 : 0);
        seen.add(show(on));
      }
      same("shuffle can deal every order", q, seen.size, deals(n === 0 ? 0 : n - 1).length);
    }

    // What is fetched ahead is what "next" will reach.
    for (let ahead = 0; ahead <= n + 1; ahead++) {
      const heard: string[] = [];
      let step = next(q);
      while (heard.length < ahead && step.play === "track" && step.queue.position !== p) {
        heard.push(current(step.queue)?.title ?? "");
        step = next(step.queue);
      }
      const got = upcoming(q, ahead).map((t) => t.title);
      same(`upcoming ${ahead}`, q, got.join(), q.repeat === "one" ? "" : heard.join());
    }
    same("needs autoplay", q, needsAutoplay(q), q.autoplay && !wraps && n > 0 && n - 1 - p < 2);
  }
  // 1 + 1 + 2·2 + 6·3 + 24·4 + 120·5 orders and places, times 24 settings.
  expect(queues).toBe(720 * 24);
});

test("playing a list starts the song picked, shuffled or not", () => {
  for (const q of [...everyQueue()].filter((q) => q.items.length < 2))
    for (let n = 0; n <= MAX; n++)
      for (let start = 0; start < Math.max(n, 1); start++)
        for (const deal of q.shuffle && n > 0 ? deals(n - 1) : [[]]) {
          const got = playNow(q, SONGS.slice(0, n), start, dealt(deal));
          sound("play", q, got);
          same("play", q, current(got), n === 0 ? null : (SONGS[start] ?? null));
          same("play forgets the last list's loop", q, got.loop, false);
        }
});
