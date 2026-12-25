import type { PlaylistSummary, SavedTrack, SongList } from "@looptone/core";
import { matchesName } from "./find";

export type LibrarySort = "recent" | "name";

export const SORT_LABEL: Record<LibrarySort, string> = { recent: "Recent", name: "A to Z" };
export const NEXT_SORT: Record<LibrarySort, LibrarySort> = { recent: "name", name: "recent" };

export const LIKED_NAME = "Liked songs";
export const LIST_NAME: Record<SongList, string> = {
  liked: LIKED_NAME,
  downloaded: "Downloaded",
  local: "Local files",
};

/** One entry on the Library screen. */
export type Shelf =
  | { kind: "liked"; songs: number; updatedAt: number | null }
  | { kind: "playlist"; playlist: PlaylistSummary };

export const shelfName = (shelf: Shelf) =>
  shelf.kind === "liked" ? LIKED_NAME : shelf.playlist.name;

const byName = (a: PlaylistSummary, b: PlaylistSummary) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

/**
 * What the Library screen lists: Liked songs pinned first, then the playlists, last changed first
 * or A to Z, all narrowed by the "Find in library" text.
 */
export function arrangeLibrary(
  playlists: readonly PlaylistSummary[],
  likes: readonly SavedTrack[],
  sort: LibrarySort,
  query: string,
): Shelf[] {
  const lastLike = likes.reduce((last, l) => Math.max(last, l.addedAt), 0);
  const liked: Shelf = { kind: "liked", songs: likes.length, updatedAt: lastLike || null };
  const sorted = [...playlists].sort(
    sort === "name" ? byName : (a, b) => b.updatedAt - a.updatedAt,
  );
  return [liked, ...sorted.map((playlist): Shelf => ({ kind: "playlist", playlist }))].filter(
    (shelf) => matchesName(shelfName(shelf), query),
  );
}
