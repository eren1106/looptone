import {
  append,
  appendAutoplay,
  current,
  emptyQueue,
  ended,
  jumpTo,
  move,
  needsAutoplay,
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
  setLoop,
  setRepeat,
  setShuffle,
  type Track,
  type TrackId,
} from "@looptone/core";
import type { SavedQueue } from "../storage";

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
  readonly cue: Cue;
  /** False until a song starts: the one restored from last time is not loaded yet. */
  readonly started: boolean;
  readonly error: Notice | null;
  /** Streams that failed in a row. */
  readonly failures: number;
};

/** After this many failed streams in a row, stop instead of skipping through the whole queue. */
export const MAX_FAILURES = 3;

export type PlayerAction =
  /** `loop`: the list starts over after its last song, as a playlist does. */
  | { type: "playNow"; tracks: readonly Track[]; start: number; fromMs?: number; loop?: boolean }
  /** `at`: their place in the play order, among what plays next. Without it, or once it has passed, last. */
  | { type: "append"; tracks: readonly Track[]; at?: number | undefined }
  /** Start the song restored from last time, from `fromMs`. */
  | { type: "resume"; fromMs: number }
  | { type: "next" }
  | { type: "previous"; positionMs: number }
  | { type: "ended" }
  | { type: "jumpTo"; index: number }
  | { type: "remove"; index: number }
  /** Take out every song but the one that plays and the suggestions after it. */
  | { type: "clear" }
  /** Undo "clear", with the player as it was before. The song that plays goes on. */
  | { type: "unclear"; before: PlayerState }
  /** Put a song that plays later in another place, by the play order. */
  | { type: "move"; from: number; to: number }
  /** Play `track` in place of the current one, from `fromMs`. */
  | { type: "replaceCurrent"; track: Track; fromMs: number }
  | { type: "shuffle"; on: boolean }
  | { type: "repeat"; repeat: Repeat }
  | { type: "autoplay"; on: boolean }
  /** What to play after the song `after`, which the queue held when they were asked for. */
  | { type: "suggestions"; after: TrackId; suggestions: readonly Suggestion[] }
  /** Start a radio: `seed` (the song it starts from, if any), then endless suggestions. */
  | { type: "radio"; seed: readonly Track[]; suggestions: readonly Suggestion[] }
  | { type: "streamFailed"; track: Track }
  | { type: "playing" };

export const initialPlayer: PlayerState = {
  queue: emptyQueue,
  suggested: new Map(),
  cue: { seq: 0, kind: "stop" },
  started: false,
  error: null,
  failures: 0,
};

/** What to store of the player, for `restorePlayer` the next time the app opens. */
export const toSaved = ({ queue, suggested }: Pick<PlayerState, "queue" | "suggested">) => ({
  queue,
  suggested: queue.items.flatMap((track, i) => {
    const why = suggested.get(track);
    return why === undefined ? [] : [[i, why] as const];
  }),
});

/** The player as it was last time. No cue: nothing loads or plays until the user presses play. */
export function restorePlayer(saved: SavedQueue | null): PlayerState {
  if (!saved) return initialPlayer;
  const { queue } = saved;
  const suggested = new Map(saved.suggested.map(([i, why]) => [queue.items[i] as Track, why]));
  return { ...initialPlayer, queue, suggested };
}

/** The song restored from last time, while neither it nor another has been started yet. */
export const waiting = (s: PlayerState): Track | null => (s.started ? null : current(s.queue));

export function playerReducer(s: PlayerState, a: PlayerAction): PlayerState {
  switch (a.type) {
    case "playNow": {
      const fresh = { ...s, suggested: new Map<Track, string>(), failures: 0 };
      const queue = setLoop(playNow(s.queue, a.tracks, a.start), a.loop ?? false);
      return start(withQueue(fresh, queue), a.fromMs ?? 0);
    }
    case "append": {
      let queue = append(s.queue, a.tracks);
      if (a.at !== undefined && a.at > s.queue.position)
        for (let i = 0; i < a.tracks.length; i++)
          queue = move(queue, s.queue.order.length + i, a.at + i);
      const added = withQueue(s, queue);
      return s.queue.position === -1 ? start(added) : added;
    }
    case "resume":
      return start(s, a.fromMs);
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
    case "clear": {
      const now = current(s.queue);
      if (!now) return s;
      const later = queueView(s).suggested.map((entry) => entry.track);
      return withQueue(s, append(playNow(s.queue, [now]), later));
    }
    case "unclear": {
      const { queue, suggested } = a.before;
      const now = current(s.queue);
      const position = queue.order.findIndex((i) => queue.items[i] === now);
      // Something else plays by now: that list stays.
      return position === -1 ? s : withQueue({ ...s, suggested }, { ...queue, position });
    }
    case "move":
      // The song may have started to play while it was dragged.
      return Math.min(a.from, a.to) > s.queue.position
        ? withQueue(s, move(s.queue, a.from, a.to))
        : s;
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
      // They take seconds to come. By then the user may have started something else.
      if (!needsAutoplay(s.queue) || !s.queue.items.some((t) => t.id === a.after)) return s;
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
      return start(withQueue({ ...s, suggested, failures: 0 }, queue));
    }
    case "streamFailed":
      return a.track === current(s.queue) ? streamFailed(s, a.track) : s;
    case "playing":
      return s.failures === 0 ? s : { ...s, failures: 0 };
  }
}

export type QueueEntry = {
  track: Track;
  /** Index into the play order, for jumpTo, remove and move. */
  index: number;
  /** Why a suggestion is there. Empty for the user's own songs. */
  why: string;
};

/**
 * The queue as the queue panel shows it: when an album plays, its songs before this one, then what
 * plays now, then the user's songs, then suggestions.
 */
export function queueView(s: PlayerState): {
  earlier: QueueEntry[];
  now: Track | null;
  fromYou: QueueEntry[];
  suggested: QueueEntry[];
} {
  const earlier: QueueEntry[] = [];
  const fromYou: QueueEntry[] = [];
  const suggested: QueueEntry[] = [];
  const { queue } = s;
  const now = current(queue);
  if (now && !s.suggested.has(now) && playsAlbum(s)) {
    for (let index = 0; index < queue.position; index++) {
      const track = queue.items[queue.order[index] as number];
      if (track && !s.suggested.has(track)) earlier.push({ track, index, why: "" });
    }
  }
  for (let index = queue.position + 1; index < queue.order.length; index++) {
    const track = queue.items[queue.order[index] as number];
    const why = track && s.suggested.get(track);
    if (track) (why === undefined ? fromYou : suggested).push({ track, index, why: why ?? "" });
  }
  return { earlier, now, fromYou, suggested };
}

/** Most of the user's songs sit beside another of their album: whole albums, and maybe a few others. */
function playsAlbum({ queue, suggested }: PlayerState): boolean {
  const albums = queue.items.filter((t) => !suggested.has(t)).map((t) => t.album?.id);
  const together = albums.filter((id, i) => id && (id === albums[i - 1] || id === albums[i + 1]));
  return together.length > albums.length / 2;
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
  return {
    ...s,
    started: true,
    cue: track ? { seq, kind: "start", track, fromMs } : { seq, kind: "stop" },
  };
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
