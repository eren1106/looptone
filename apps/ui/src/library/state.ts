import {
  inRange,
  insertNew,
  moveItem,
  type Playlist,
  type PlaylistId,
  type PlaylistSummary,
  removeAt,
  type SavedTrack,
  type TrackId,
} from "@looptone/core";
import { moveAbove } from "./order";

/** A liked song at its place. One that was taken out keeps its place, for an undo. */
type LikePlace = SavedTrack & { readonly removed?: true };

/** The library as the UI shows it: the server's copy, with the user's latest edits already applied. */
export type LibraryState = {
  readonly status: "loading" | "ready" | "error";
  /** In the order the user gave them. New ones go on top. */
  readonly likes: readonly SavedTrack[];
  /** `likes`, with the songs taken out since the library loaded still in between. */
  readonly likePlaces: readonly LikePlace[];
  /** Newest first, as the server lists them. */
  readonly playlists: readonly PlaylistSummary[];
  /** Playlists the user opened, with their songs. */
  readonly details: ReadonlyMap<PlaylistId, Playlist>;
};

/** One change to a playlist, as the user makes it. The server is sent the same change. */
export type PlaylistEdit =
  | { kind: "rename"; name: string }
  | { kind: "add"; tracks: readonly SavedTrack[]; position?: number }
  | { kind: "remove"; position: number; trackId: TrackId }
  | { kind: "move"; from: number; to: number; trackId: TrackId };

/** What a playlist looked like before an edit, to put back when the edit fails. */
export type Snapshot = { summary?: PlaylistSummary; detail?: Playlist; index: number };

export type LibraryAction =
  | { type: "loaded"; likes: readonly SavedTrack[]; playlists: readonly PlaylistSummary[] }
  | { type: "failed" }
  /** Trying again after a failed load. */
  | { type: "reloading" }
  /** Add a liked song on top, or replace it. One that comes back with its old date was not new. */
  | { type: "like"; saved: SavedTrack }
  | { type: "unlike"; trackId: TrackId }
  /** Put a liked song right above another one, or last. */
  | { type: "moveLike"; trackId: TrackId; above: TrackId | null }
  /** The server's copy of the liked songs. */
  | { type: "likes"; likes: readonly SavedTrack[] }
  /** The server's copy of one playlist. A playlist not listed yet is new and goes first. */
  | { type: "playlist"; playlist: Playlist }
  | { type: "edit"; id: PlaylistId; edit: PlaylistEdit }
  | { type: "deleted"; id: PlaylistId }
  | { type: "restore"; id: PlaylistId; snapshot: Snapshot };

export const initialLibrary: LibraryState = {
  status: "loading",
  likes: [],
  likePlaces: [],
  playlists: [],
  details: new Map(),
};

const withLikes = (s: LibraryState, likePlaces: readonly LikePlace[]): LibraryState => ({
  ...s,
  likePlaces,
  likes: likePlaces.filter((l) => !l.removed),
});

export function libraryReducer(s: LibraryState, a: LibraryAction): LibraryState {
  switch (a.type) {
    case "loaded":
      return { ...withLikes(s, a.likes), status: "ready", playlists: a.playlists };
    case "failed":
      return { ...s, status: "error" };
    case "reloading":
      return { ...s, status: "loading" };
    case "like": {
      const known = s.likePlaces.find((l) => l.track.id === a.saved.track.id);
      if (known && (!known.removed || known.addedAt === a.saved.addedAt))
        return withLikes(
          s,
          s.likePlaces.map((l) => (l === known ? a.saved : l)),
        );
      return withLikes(s, [a.saved, ...s.likePlaces.filter((l) => l !== known)]);
    }
    case "unlike":
      return withLikes(
        s,
        s.likePlaces.map((l) => (l.track.id === a.trackId ? { ...l, removed: true } : l)),
      );
    case "moveLike":
      return withLikes(s, moveAbove(s.likePlaces, a.trackId, a.above));
    case "likes":
      return withLikes(s, a.likes);
    case "playlist": {
      const { tracks: _, ...summary } = a.playlist;
      const listed = s.playlists.some((p) => p.id === summary.id);
      return {
        ...s,
        playlists: listed
          ? s.playlists.map((p) => (p.id === summary.id ? summary : p))
          : [summary, ...s.playlists],
        details: new Map(s.details).set(a.playlist.id, a.playlist),
      };
    }
    case "edit": {
      const details = new Map(s.details);
      const detail = details.get(a.id);
      if (detail) details.set(a.id, editDetail(detail, a.edit));
      return {
        ...s,
        playlists: s.playlists.map((p) => (p.id === a.id ? editSummary(p, a.edit) : p)),
        details,
      };
    }
    case "deleted": {
      const details = new Map(s.details);
      details.delete(a.id);
      return { ...s, playlists: s.playlists.filter((p) => p.id !== a.id), details };
    }
    case "restore": {
      const { summary, detail, index } = a.snapshot;
      const others = s.playlists.filter((p) => p.id !== a.id);
      const details = new Map(s.details);
      if (detail) details.set(a.id, detail);
      else details.delete(a.id);
      const playlists = summary
        ? [...others.slice(0, index), summary, ...others.slice(index)]
        : others;
      return { ...s, playlists, details };
    }
  }
}

/** For each song, the playlists that hold it, in list order: the + button's check and label. */
export function playlistsByTrack(
  playlists: readonly PlaylistSummary[],
): ReadonlyMap<TrackId, readonly PlaylistSummary[]> {
  const byTrack = new Map<TrackId, PlaylistSummary[]>();
  for (const p of playlists)
    for (const id of p.trackIds) {
      const list = byTrack.get(id);
      if (list) list.push(p);
      else byTrack.set(id, [p]);
    }
  return byTrack;
}

export function snapshot(s: LibraryState, id: PlaylistId): Snapshot {
  const index = s.playlists.findIndex((p) => p.id === id);
  const summary = s.playlists[index];
  const detail = s.details.get(id);
  return { ...(summary ? { summary } : {}), ...(detail ? { detail } : {}), index };
}

/** Apply an edit to a list of song ids or of songs. Returns the list unchanged when it does not fit. */
function editList<T>(
  list: readonly T[],
  edit: PlaylistEdit,
  add: readonly T[],
  id: (t: T) => string,
) {
  switch (edit.kind) {
    case "rename":
      return [...list];
    case "add":
      return insertNew(list, add, id, edit.position);
    case "remove":
      return list[edit.position] !== undefined && id(list[edit.position] as T) === edit.trackId
        ? removeAt(list, edit.position)
        : [...list];
    case "move":
      return list[edit.from] !== undefined &&
        id(list[edit.from] as T) === edit.trackId &&
        inRange(list, edit.to)
        ? moveItem(list, edit.from, edit.to)
        : [...list];
  }
}

const addedTracks = (edit: PlaylistEdit) => (edit.kind === "add" ? edit.tracks : []);

function editSummary(p: PlaylistSummary, edit: PlaylistEdit): PlaylistSummary {
  if (edit.kind === "rename") return { ...p, name: edit.name };
  const added = addedTracks(edit).map((t) => t.track.id);
  return { ...p, trackIds: editList(p.trackIds, edit, added, (v) => v) };
}

function editDetail(p: Playlist, edit: PlaylistEdit): Playlist {
  const summary = editSummary(p, edit);
  return {
    ...p,
    ...summary,
    tracks: editList(p.tracks, edit, addedTracks(edit), (t) => t.track.id),
  };
}
