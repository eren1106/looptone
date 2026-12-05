// Ordered-list edits for playlists. The server stores their result, and the UI applies the same
// edit at once so that the screen does not wait for the server.

/**
 * Insert `items` at `index` (clamped to the list), leaving out each item whose key is already in
 * the list or earlier in `items`.
 */
export function insertNew<T>(
  list: readonly T[],
  items: readonly T[],
  key: (item: T) => string,
  index = list.length,
): T[] {
  const seen = new Set(list.map(key));
  const fresh = items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const at = Math.min(Math.max(index, 0), list.length);
  return [...list.slice(0, at), ...fresh, ...list.slice(at)];
}

export function removeAt<T>(list: readonly T[], index: number): T[] {
  return list.filter((_, i) => i !== index);
}

/** Move the item at `from` so that it ends up at `to`. Out-of-range indexes change nothing. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (from === to || !inRange(list, from) || !inRange(list, to)) return out;
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item as T);
  return out;
}

export const inRange = (list: readonly unknown[], index: number): boolean =>
  Number.isInteger(index) && index >= 0 && index < list.length;
