import type { Track } from "@looptone/core";

/**
 * Where a dragged row ends up. `over` is the row under the pointer, `after` is true in its lower
 * half. The answer is the index the row has once moved, as moveItem expects.
 */
export function dropIndex(from: number, over: number, after: boolean): number {
  const slot = after ? over + 1 : over;
  return slot > from ? slot - 1 : slot;
}

/** True when the queue holds exactly these songs: the list's play button then pauses and resumes. */
export function isQueued(queued: readonly Track[], tracks: readonly Track[]): boolean {
  return (
    queued.length > 0 &&
    queued.length === tracks.length &&
    queued.every((t, i) => t.videoId === tracks[i]?.videoId)
  );
}
