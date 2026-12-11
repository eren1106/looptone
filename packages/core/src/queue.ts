import type { Track } from "./types";

export type Repeat = "off" | "all" | "one";

export type Queue = {
  /** Tracks in the order the user added them. */
  readonly items: readonly Track[];
  /** Play order: indexes into `items`. The identity order when shuffle is off. */
  readonly order: readonly number[];
  /** Index into `order` of the current track. -1 when the queue is empty. */
  readonly position: number;
  readonly shuffle: boolean;
  readonly repeat: Repeat;
  readonly autoplay: boolean;
  /** The list loops by itself, as a playlist does, whatever `repeat` says. Set per list played. */
  readonly loop: boolean;
};

/** What the player must do after a step. */
export type Step = { queue: Queue; play: "track" | "restart" | "stop" };

export type Random = () => number;

/** Seconds into a track after which "previous" restarts it instead of going back. */
export const RESTART_AFTER_MS = 3000;

export const emptyQueue: Queue = {
  items: [],
  order: [],
  position: -1,
  shuffle: false,
  repeat: "off",
  autoplay: true,
  loop: false,
};

export function current(q: Queue): Track | null {
  const item = q.order[q.position];
  return item === undefined ? null : (q.items[item] ?? null);
}

/**
 * Replace the queue with `tracks` and start at `start`. Keeps the shuffle, repeat and autoplay
 * settings. The new list does not loop until `setLoop` says so.
 */
export function playNow(
  q: Queue,
  tracks: readonly Track[],
  start = 0,
  random: Random = Math.random,
): Queue {
  if (tracks.length === 0) return { ...q, items: [], order: [], position: -1, loop: false };
  const first = clamp(start, 0, tracks.length - 1);
  const identity = tracks.map((_, i) => i);
  if (!q.shuffle) return { ...q, items: tracks, order: identity, position: first, loop: false };
  return {
    ...q,
    loop: false,
    items: tracks,
    order: [first, ...shuffled(without(identity, first), random)],
    position: 0,
  };
}

/** Add tracks after everything in the queue. */
export function append(q: Queue, tracks: readonly Track[]): Queue {
  if (tracks.length === 0) return q;
  const added = tracks.map((_, i) => q.items.length + i);
  return {
    ...q,
    items: [...q.items, ...tracks],
    order: [...q.order, ...added],
    position: q.position === -1 ? 0 : q.position,
  };
}

/** Insert one track to play right after the current one. */
export function playNext(q: Queue, track: Track): Queue {
  if (q.position === -1) return append(q, [track]);
  const added = q.items.length;
  const order = [...q.order];
  order.splice(q.position + 1, 0, added);
  return { ...q, items: [...q.items, track], order };
}

/** The user pressed "next". Skips even when repeat is "one". */
export function next(q: Queue): Step {
  if (q.position === -1) return { queue: q, play: "stop" };
  if (q.position < q.order.length - 1)
    return { queue: { ...q, position: q.position + 1 }, play: "track" };
  if (!wraps(q)) return { queue: q, play: "stop" };
  return { queue: { ...q, position: 0 }, play: "track" };
}

/** The current track played to its end. */
export function ended(q: Queue): Step {
  if (q.repeat === "one" && q.position !== -1) return { queue: q, play: "restart" };
  return next(q);
}

/** The user pressed "previous" at `positionMs` into the current track. */
export function previous(q: Queue, positionMs: number): Step {
  if (q.position === -1) return { queue: q, play: "stop" };
  if (positionMs > RESTART_AFTER_MS) return { queue: q, play: "restart" };
  if (q.position > 0) return { queue: { ...q, position: q.position - 1 }, play: "track" };
  if (wraps(q)) return { queue: { ...q, position: q.order.length - 1 }, play: "track" };
  return { queue: q, play: "restart" };
}

/** Jump to the track at `index` of the play order. */
export function jumpTo(q: Queue, index: number): Step {
  if (index < 0 || index >= q.order.length) return { queue: q, play: "stop" };
  return { queue: { ...q, position: index }, play: "track" };
}

/**
 * Turn shuffle on or off. The current track keeps playing.
 * On: the current track moves to the front and the rest is shuffled.
 * Off: the play order returns to the order the user added the tracks.
 */
export function setShuffle(q: Queue, on: boolean, random: Random = Math.random): Queue {
  if (on === q.shuffle) return q;
  const now = q.order[q.position];
  const identity = q.items.map((_, i) => i);
  if (now === undefined)
    return { ...q, shuffle: on, order: on ? shuffled(identity, random) : identity };
  if (!on) return { ...q, shuffle: false, order: identity, position: now };
  return {
    ...q,
    shuffle: true,
    order: [now, ...shuffled(without(identity, now), random)],
    position: 0,
  };
}

export function setRepeat(q: Queue, repeat: Repeat): Queue {
  return { ...q, repeat };
}

export function setLoop(q: Queue, loop: boolean): Queue {
  return { ...q, loop };
}

export function setAutoplay(q: Queue, autoplay: boolean): Queue {
  return { ...q, autoplay };
}

/** Remove the track at `index` of the play order. */
export function remove(q: Queue, index: number): Queue {
  const item = q.order[index];
  if (item === undefined) return q;
  const items = q.items.filter((_, i) => i !== item);
  const order = q.order.filter((_, i) => i !== index).map((i) => (i > item ? i - 1 : i));
  let position = q.position;
  if (index < q.position) position -= 1;
  else if (index === q.position && position >= order.length) position = order.length - 1;
  return { ...q, items, order, position };
}

/**
 * Put `track` in place of the current track, as when the user picks another upload of the song.
 * The play order, the history and what plays next stay as they are.
 */
export function replaceCurrent(q: Queue, track: Track): Queue {
  const item = q.order[q.position];
  if (item === undefined) return q;
  return { ...q, items: q.items.map((t, i) => (i === item ? track : t)) };
}

/** Move the track at play-order index `from` to `to`. The current track stays current. */
export function move(q: Queue, from: number, to: number): Queue {
  if (from === to || q.order[from] === undefined || to < 0 || to >= q.order.length) return q;
  const now = q.order[q.position];
  const order = [...q.order];
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved as number);
  return { ...q, order, position: now === undefined ? q.position : order.indexOf(now) };
}

/** The next `n` tracks the player will reach with "next". Used to fetch stream URLs ahead of time. */
export function upcoming(q: Queue, n: number): Track[] {
  if (q.position === -1 || q.repeat === "one") return [];
  const out: Track[] = [];
  for (let step = 1; step <= n; step++) {
    let index = q.position + step;
    if (index >= q.order.length) {
      if (!wraps(q)) break;
      index -= q.order.length;
      if (index === q.position) break;
    }
    const track = q.items[q.order[index] as number];
    if (track) out.push(track);
  }
  return out;
}

/** True when autoplay must add tracks from "up next" so that playback does not stop. */
export function needsAutoplay(q: Queue, keepAhead = 2): boolean {
  if (!q.autoplay || wraps(q) || q.position === -1) return false;
  return q.order.length - 1 - q.position < keepAhead;
}

/** Append autoplay suggestions, minus the ones already in the queue. */
export function appendAutoplay(q: Queue, suggestions: readonly Track[]): Queue {
  const seen = new Set(q.items.map((t) => t.id));
  const fresh = suggestions.filter((t) => {
    if (seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });
  return append(q, fresh);
}

/** After the last track, the queue starts over. */
function wraps(q: Queue): boolean {
  return q.repeat === "all" || q.loop;
}

function shuffled(values: readonly number[], random: Random): number[] {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as number, out[i] as number];
  }
  return out;
}

function without(values: readonly number[], value: number): number[] {
  return values.filter((v) => v !== value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
