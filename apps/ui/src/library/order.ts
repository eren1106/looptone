import type { Track, TrackId } from "@looptone/core";

/**
 * Where a dragged row ends up. `over` is the row under the pointer, `after` is true in its lower
 * half. The answer is the index the row has once moved, as moveItem expects.
 */
export function dropIndex(from: number, over: number, after: boolean): number {
  const slot = after ? over + 1 : over;
  return slot > from ? slot - 1 : slot;
}

/** Put a song right above another one, or last when `above` is null. */
export function moveAbove<T extends { track: Track }>(
  list: readonly T[],
  id: TrackId,
  above: TrackId | null,
): T[] {
  const song = list.find((s) => s.track.id === id);
  if (!song || above === id) return [...list];
  const out = list.filter((s) => s !== song);
  const at = out.findIndex((s) => s.track.id === above);
  out.splice(at < 0 ? out.length : at, 0, song);
  return out;
}

/** True when the queue holds exactly these songs: the list's play button then pauses and resumes. */
export function isQueued(queued: readonly Track[], tracks: readonly Track[]): boolean {
  return (
    queued.length > 0 &&
    queued.length === tracks.length &&
    queued.every((t, i) => t.id === tracks[i]?.id)
  );
}
