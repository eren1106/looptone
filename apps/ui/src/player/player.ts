import {
  append,
  appendAutoplay,
  current,
  emptyQueue,
  ended,
  jumpTo,
  move,
  next,
  playNow,
  previous,
  type Queue,
  type Repeat,
  remove,
  replaceCurrent,
  type Step,
  type Suggestion,
  setAutoplay,
  setRepeat,
  setShuffle,
  type Track,
} from "@looptone/core";

/** What the audio element must do next. `seq` changes on every cue, so the same cue twice still runs. */
export type Cue =
  | { readonly seq: number; readonly kind: "stop" }
  | {
      readonly seq: number;
      readonly kind: "start";
      readonly track: Track;
      readonly fromMs: number;
    };

export type Notice = { readonly seq: number; readonly text: string };

export type PlayerState = {
  readonly queue: Queue;
  /**
   * Tracks that autoplay or a radio added, by object identity, and why each is there. Core keeps
   * the Track objects it is given, and a song the user adds is always a new object, so identity
   * tells the two apart.
   */
  readonly suggested: ReadonlyMap<Track, string>;
  /** Tracks another device added, by object identity, and that device's name. */
  readonly addedBy: ReadonlyMap<Track, string>;
  readonly cue: Cue;
  readonly error: Notice | null;
  /** Streams that failed in a row. */
  readonly failures: number;
};

/** After this many failed streams in a row, stop instead of skipping through the whole queue. */
export const MAX_FAILURES = 3;

export type PlayerAction =
  | { type: "playNow"; tracks: readonly Track[]; start: number; fromMs?: number }
  /** `by`: the device that added the songs, when it was not this one. */
  | { type: "append"; tracks: readonly Track[]; by?: string }
  | { type: "next" }
  | { type: "previous"; positionMs: number }
  | { type: "ended" }
  | { type: "jumpTo"; index: number }
  | { type: "remove"; index: number }
  /** Play `track` in place of the current one, from `fromMs`. */
  | { type: "replaceCurrent"; track: Track; fromMs: number }
  | { type: "shuffle"; on: boolean }
  | { type: "repeat"; repeat: Repeat }
  | { type: "autoplay"; on: boolean }
  | { type: "suggestions"; suggestions: readonly Suggestion[] }
  /** Start a radio: `seed` (the song it starts from, if any), then endless suggestions. */
  | { type: "radio"; seed: readonly Track[]; suggestions: readonly Suggestion[] }
  | { type: "streamFailed"; track: Track }
  | { type: "playing" };

export const initialPlayer: PlayerState = {
  queue: emptyQueue,
  suggested: new Map(),
  addedBy: new Map(),
  cue: { seq: 0, kind: "stop" },
  error: null,
  failures: 0,
};

export function playerReducer(s: PlayerState, a: PlayerAction): PlayerState {
  switch (a.type) {
    case "playNow": {
      const fresh = { ...s, suggested: new Map<Track, string>(), addedBy: new Map(), failures: 0 };
      return start(withQueue(fresh, playNow(s.queue, a.tracks, a.start)), a.fromMs ?? 0);
    }
    case "append": {
      const { by } = a;
      const addedBy = by
        ? new Map([...s.addedBy, ...a.tracks.map((t) => [t, by] as const)])
        : s.addedBy;
      const added = withQueue({ ...s, addedBy }, append(s.queue, a.tracks));
      return s.queue.position === -1 ? start(added) : added;
    }
    case "next":
      return step(s, next(s.queue));
    case "previous":
      return step(s, previous(s.queue, a.positionMs));
    case "ended":
      return step(s, ended(s.queue));
    case "jumpTo":
      return step(s, jumpTo(s.queue, a.index));
    case "remove":
      return withQueue(s, remove(s.queue, a.index));
    case "replaceCurrent":
      return start({ ...s, queue: replaceCurrent(s.queue, a.track), failures: 0 }, a.fromMs);
    case "shuffle":
      return withQueue(s, setShuffle(s.queue, a.on));
    case "repeat":
      return withQueue(s, setRepeat(s.queue, a.repeat));
    case "autoplay": {
      const queue = setAutoplay(s.queue, a.on);
      return withQueue(s, a.on ? queue : dropSuggestions(queue, s.suggested));
    }
    case "suggestions": {
      if (!s.queue.autoplay) return s;
      const queue = appendAutoplay(
        s.queue,
        a.suggestions.map((x) => x.track),
      );
      const why = new Map(a.suggestions.map((x) => [x.track, x.why]));
      const added = queue.items.slice(s.queue.items.length);
      const suggested = new Map([
        ...s.suggested,
        ...added.map((t) => [t, why.get(t) ?? ""] as const),
      ]);
      return withQueue({ ...s, suggested }, queue);
    }
    case "radio": {
      const tracks = [...a.seed, ...a.suggestions.map((x) => x.track)];
      const suggested = new Map(a.suggestions.map((x) => [x.track, x.why]));
      const queue = setAutoplay(playNow(s.queue, tracks, 0), true);
      return start(withQueue({ ...s, suggested, addedBy: new Map(), failures: 0 }, queue));
    }
    case "streamFailed":
      return a.track === current(s.queue) ? streamFailed(s, a.track) : s;
    case "playing":
      return s.failures === 0 ? s : { ...s, failures: 0 };
  }
}

export type QueueEntry = {
  track: Track;
  /** Index into the play order, for jumpTo and remove. */
  index: number;
  /** Why a suggestion is there. Empty for the user's own songs. */
  why: string;
  /** The device that added the song, when it was not this one. */
  by: string | null;
};

/** The queue as the queue panel shows it: what plays now, then the user's songs, then suggestions. */
export function queueView(s: PlayerState): {
  now: Track | null;
  fromYou: QueueEntry[];
  suggested: QueueEntry[];
} {
  const fromYou: QueueEntry[] = [];
  const suggested: QueueEntry[] = [];
  const { queue } = s;
  for (let index = queue.position + 1; index < queue.order.length; index++) {
    const track = queue.items[queue.order[index] as number];
    const why = track && s.suggested.get(track);
    const by = (track && s.addedBy.get(track)) ?? null;
    if (track) (why === undefined ? fromYou : suggested).push({ track, index, why: why ?? "", by });
  }
  return { now: current(queue), fromYou, suggested };
}

function streamFailed(s: PlayerState, track: Track): PlayerState {
  const failures = s.failures + 1;
  if (failures >= MAX_FAILURES) {
    const text = `${failures} songs in a row didn't load. Check your internet connection and that the Looptone server is running. Downloaded songs play offline.`;
    return { ...s, failures, error: notice(s, text), cue: { seq: s.cue.seq + 1, kind: "stop" } };
  }
  const skip = next(s.queue);
  const text =
    skip.play === "stop"
      ? `Couldn't play "${track.title}".`
      : `Couldn't play "${track.title}". Playing the next song.`;
  return { ...step(s, skip), failures, error: notice(s, text) };
}

/** Apply a core step: its queue, and the cue it asks for. */
function step(s: PlayerState, { queue, play }: Step): PlayerState {
  const moved = withQueue(s, queue);
  return play === "stop" ? { ...moved, cue: { seq: s.cue.seq + 1, kind: "stop" } } : start(moved);
}

/** Cue the current track to play from `fromMs`. */
function start(s: PlayerState, fromMs = 0): PlayerState {
  const track = current(s.queue);
  const seq = s.cue.seq + 1;
  return { ...s, cue: track ? { seq, kind: "start", track, fromMs } : { seq, kind: "stop" } };
}

function withQueue(s: PlayerState, queue: Queue): PlayerState {
  return { ...s, queue: userFirst(queue, s.suggested) };
}

/** Keep the user's own songs ahead of autoplay suggestions in what plays next. */
function userFirst(q: Queue, suggested: ReadonlyMap<Track, string>): Queue {
  let out = q;
  let slot = q.position + 1;
  for (let index = slot; index < q.order.length; index++) {
    const track = q.items[q.order[index] as number];
    if (track && !suggested.has(track)) out = move(out, index, slot++);
  }
  return out;
}

/** Remove the suggestions that have not played yet. */
function dropSuggestions(q: Queue, suggested: ReadonlyMap<Track, string>): Queue {
  let out = q;
  for (let index = q.order.length - 1; index > q.position; index--) {
    const track = q.items[q.order[index] as number];
    if (track && suggested.has(track)) out = remove(out, index);
  }
  return out;
}

function notice(s: PlayerState, text: string): Notice {
  return { seq: (s.error?.seq ?? 0) + 1, text };
}
