import type {
  AddTracks,
  ImportRequest,
  Playlist,
  PlaylistId,
  PlaylistSummary,
  SavedTrack,
  Track,
  TrackId,
} from "@looptone/core";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  deleteLike,
  deletePlaylist as deletePlaylistRequest,
  deleteTrack,
  getImportPreview,
  getLikes,
  getPlaylist,
  getPlaylists,
  HttpError,
  patchPlaylist,
  patchTrack,
  postImport,
  postPlaylist,
  postPlaylistSync,
  postTracks,
  putLike,
} from "../api";
import type { Notify } from "../player/usePlayer";
import { createLikes } from "./likes";
import { createMoves } from "./moves";
import {
  initialLibrary,
  type LibraryState,
  libraryReducer,
  type PlaylistEdit,
  playlistsByTrack,
  snapshot,
} from "./state";
import { createWrites } from "./writes";

const OFFLINE = "Check that the Looptone server is running.";
/** The line that new playlists wait in: they have no id yet. */
const NEW_PLAYLIST = "playlist:new";

/** How opening a playlist went. Its songs are in `state.details` once it is "ready". */
export type PlaylistLoad = "ready" | "missing" | "error";

/** `position` and `addedAt` put a song back as it was; `quiet` skips the message. */
export type AddOptions = { position?: number; addedAt?: number; quiet?: boolean };

export type Library = {
  state: LibraryState;
  /** Load the library again after it failed to load. */
  reload: () => void;
  isLiked: (id: TrackId) => boolean;
  toggleLike: (track: Track) => void;
  /** Move a song in Liked songs. `tracks` is the list as the user sees it. */
  moveLiked: (tracks: readonly Track[], from: number, to: number) => void;
  /** The playlists a song is in, in sidebar order. */
  playlistsWith: (id: TrackId) => readonly PlaylistSummary[];
  loadPlaylist: (id: PlaylistId) => Promise<PlaylistLoad>;
  /** Make a playlist; the server names it. Null when it could not be made. */
  createPlaylist: (tracks?: readonly Track[]) => Promise<Playlist | null>;
  /** Save a YouTube playlist as a new playlist. Null when it could not be saved. */
  importPlaylist: (request: ImportRequest) => Promise<Playlist | null>;
  syncPlaylist: (id: PlaylistId) => Promise<Playlist | null>;
  renamePlaylist: (id: PlaylistId, name: string) => void;
  deletePlaylist: (id: PlaylistId) => void;
  addToPlaylist: (id: PlaylistId, tracks: readonly Track[], options?: AddOptions) => void;
  removeFromPlaylist: (id: PlaylistId, track: Track) => void;
  moveInPlaylist: (id: PlaylistId, from: number, to: number) => void;
};

const LibraryContext = createContext<Library | null>(null);

export function useLibrary(): Library {
  const library = useContext(LibraryContext);
  if (!library) throw new Error("useLibrary needs a LibraryProvider");
  return library;
}

export function LibraryProvider({ notify, children }: { notify: Notify; children: ReactNode }) {
  const library = useLibraryStore(notify);
  return <LibraryContext.Provider value={library}>{children}</LibraryContext.Provider>;
}

const quoted = (tracks: readonly Track[]) =>
  tracks.length === 1 ? `"${tracks[0]?.title}"` : `${tracks.length} songs`;

const findPlaylist = (s: LibraryState, id: PlaylistId) => s.playlists.find((p) => p.id === id);

/** Why a playlist edit failed, in words. */
function editFailure(error: unknown): string {
  if (error instanceof HttpError && error.status === 404) return "The playlist was deleted.";
  if (error instanceof HttpError && error.status === 409)
    return "It changed in another window, so it was reloaded.";
  return OFFLINE;
}

/**
 * The library, loaded once and edited optimistically: each edit shows at once, goes to the server
 * in order with the other edits of the same thing, and is undone with a message if it fails.
 */
function useLibraryStore(notify: Notify): Library {
  const [state, dispatch] = useReducer(libraryReducer, initialLibrary);
  const [writes] = useState(createWrites);
  /** The state as of the last render, for edits that need what was there before them. */
  const latest = useRef(state);
  latest.current = state;
  const reloadLikes = useCallback(() => {
    writes.readAll(getLikes).then(
      (likes) => dispatch({ type: "likes", likes }),
      () => {},
    );
  }, [writes]);
  const [writeLike] = useState(() =>
    createLikes({
      writes,
      reload: reloadLikes,
      shown: (id) => latest.current.likes.find((l) => l.track.id === id) ?? null,
      show: (trackId, saved) =>
        dispatch(saved ? { type: "like", saved } : { type: "unlike", trackId }),
    }),
  );

  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the retry
  useEffect(() => {
    let live = true;
    writes
      .readAll(() => Promise.all([getLikes(), getPlaylists()]))
      .then(
        ([likes, playlists]) => live && dispatch({ type: "loaded", likes, playlists }),
        () => live && dispatch({ type: "failed" }),
      );
    return () => {
      live = false;
    };
  }, [attempt]);
  const reload = useCallback(() => {
    dispatch({ type: "reloading" });
    setAttempt((n) => n + 1);
  }, []);

  const liked = useMemo(() => new Set(state.likes.map((l) => l.track.id)), [state.likes]);

  const like = useCallback(
    (track: Track, likedAt?: number) => {
      const saved: SavedTrack = { track, addedAt: likedAt ?? Date.now() };
      const put = () => putLike(likedAt === undefined ? { track } : { track, likedAt });
      writeLike(track.id, saved, put).then((ok) => {
        if (ok === false)
          notify(`Couldn't add "${track.title}" to Liked songs. ${OFFLINE}`, "error");
      });
    },
    [writeLike, notify],
  );

  const unlike = useCallback(
    (saved: SavedTrack) => {
      const { track } = saved;
      notify(`Removed "${track.title}" from Liked songs`, "info", {
        label: "Undo",
        run: () => like(track, saved.addedAt),
      });
      writeLike(track.id, null, () => deleteLike(track.id).then(() => null)).then((ok) => {
        if (ok === false)
          notify(`Couldn't remove "${track.title}" from Liked songs. ${OFFLINE}`, "error");
      });
    },
    [writeLike, notify, like],
  );

  const toggleLike = useCallback(
    (track: Track) => {
      const saved = latest.current.likes.find((l) => l.track.id === track.id);
      if (saved) unlike(saved);
      else {
        like(track);
        notify(`Added "${track.title}" to Liked songs`);
      }
    },
    [like, unlike, notify],
  );

  const moveLiked = useMemo(
    () =>
      createMoves({
        list: "liked",
        writes,
        notify,
        show: (trackId, above) => dispatch({ type: "moveLike", trackId, above }),
        reload: reloadLikes,
      }),
    [writes, notify, reloadLikes],
  );

  /** Show the server's copy of a playlist, or drop it when the server no longer has it. */
  const show = useCallback((id: PlaylistId, playlist: Playlist | null) => {
    if (playlist) dispatch({ type: "playlist", playlist });
    else dispatch({ type: "deleted", id });
  }, []);

  /**
   * Show an edit at once and send it. When the last edit in line fails, the playlist is fetched
   * again so the screen matches what is stored; if even that fails, it goes back to how it was
   * before this edit.
   */
  const editPlaylist = useCallback(
    (id: PlaylistId, edit: PlaylistEdit, write: () => Promise<Playlist>, failed: string) => {
      const before = snapshot(latest.current, id);
      dispatch({ type: "edit", id, edit });
      writes.run(`playlist:${id}`, write).then((r) => {
        if (r.ok) {
          if (r.last) dispatch({ type: "playlist", playlist: r.value });
          return;
        }
        notify(`${failed} ${editFailure(r.error)}`, "error");
        if (!r.last) return;
        writes
          .read(`playlist:${id}`, () => getPlaylist(id))
          .then((again) => {
            if (!again.last) return;
            if (again.ok) show(id, again.value);
            else dispatch({ type: "restore", id, snapshot: before });
          });
      });
    },
    [writes, notify, show],
  );

  const loadPlaylist = useCallback(
    async (id: PlaylistId): Promise<PlaylistLoad> => {
      // In line with the edits, so an older copy never replaces an edit still on its way.
      const r = await writes.read(`playlist:${id}`, () => getPlaylist(id));
      if (!r.ok) return "error";
      if (r.last) show(id, r.value);
      return r.value ? "ready" : "missing";
    },
    [writes, show],
  );

  const createPlaylist = useCallback(
    async (tracks: readonly Track[] = []): Promise<Playlist | null> => {
      const r = await writes.run(NEW_PLAYLIST, () => postPlaylist({ tracks: [...tracks] }));
      if (r.ok) dispatch({ type: "playlist", playlist: r.value });
      else notify(`Couldn't make a new playlist. ${OFFLINE}`, "error");
      return r.ok ? r.value : null;
    },
    [writes, notify],
  );

  const importPlaylist = useCallback(
    async (request: ImportRequest): Promise<Playlist | null> => {
      const r = await writes.run(NEW_PLAYLIST, () => postImport(request));
      if (r.ok) dispatch({ type: "playlist", playlist: r.value });
      else notify(`Couldn't import "${request.name}". ${OFFLINE}`, "error");
      return r.ok ? r.value : null;
    },
    [writes, notify],
  );

  const syncPlaylist = useCallback(
    async (id: PlaylistId): Promise<Playlist | null> => {
      const summary = findPlaylist(latest.current, id);
      const sourceId = summary?.importedFrom?.youtubePlaylistId;
      if (!summary || !sourceId) return null;
      try {
        const preview = await getImportPreview(sourceId);
        const r = await writes.run(`playlist:${id}`, () =>
          postPlaylistSync(id, {
            youtubePlaylistId: sourceId,
            name: summary.name,
            tracks: preview.tracks,
            sourceTracks: preview.sourceTracks,
          }),
        );
        if (r.ok) {
          dispatch({ type: "playlist", playlist: r.value });
          notify(`Synced "${summary.name}"`);
          return r.value;
        }
        notify(`Couldn't sync "${summary.name}". ${OFFLINE}`, "error");
      } catch {
        notify(
          `Couldn't read the YouTube playlist for "${summary.name}". Check your connection and try again.`,
          "error",
        );
      }
      return null;
    },
    [writes, notify],
  );

  const renamePlaylist = useCallback(
    (id: PlaylistId, name: string) => {
      const p = findPlaylist(latest.current, id);
      const trimmed = name.trim();
      if (!p || !trimmed || trimmed === p.name) return;
      editPlaylist(
        id,
        { kind: "rename", name: trimmed },
        () => patchPlaylist(id, trimmed),
        `Couldn't rename "${p.name}".`,
      );
    },
    [editPlaylist],
  );

  const deletePlaylist = useCallback(
    (id: PlaylistId) => {
      const before = snapshot(latest.current, id);
      const name = before.summary?.name ?? "the playlist";
      dispatch({ type: "deleted", id });
      notify(`Deleted "${name}"`);
      writes
        .run(`playlist:${id}`, () => deletePlaylistRequest(id))
        .then((r) => {
          if (r.ok) return;
          dispatch({ type: "restore", id, snapshot: before });
          notify(`Couldn't delete "${name}". ${OFFLINE}`, "error");
        });
    },
    [writes, notify],
  );

  const addToPlaylist = useCallback(
    (id: PlaylistId, tracks: readonly Track[], options: AddOptions = {}) => {
      const p = findPlaylist(latest.current, id);
      if (!p) return;
      const fresh = tracks.filter((t) => !p.trackIds.includes(t.id));
      if (fresh.length === 0) {
        if (!options.quiet)
          notify(`${quoted(tracks)} ${tracks.length === 1 ? "is" : "are"} already in ${p.name}`);
        return;
      }
      const { position, addedAt } = options;
      const add: AddTracks = {
        tracks: fresh,
        ...(position === undefined ? {} : { position }),
        ...(addedAt === undefined ? {} : { addedAt }),
      };
      const savedAt = addedAt ?? Date.now();
      editPlaylist(
        id,
        {
          kind: "add",
          tracks: fresh.map((track) => ({ track, addedAt: savedAt })),
          ...(position === undefined ? {} : { position }),
        },
        () => postTracks(id, add),
        `Couldn't add ${quoted(fresh)} to ${p.name}.`,
      );
      if (!options.quiet) notify(`Added ${quoted(fresh)} to ${p.name}`);
    },
    [editPlaylist, notify],
  );

  const removeFromPlaylist = useCallback(
    (id: PlaylistId, track: Track) => {
      const p = findPlaylist(latest.current, id);
      const position = p ? p.trackIds.indexOf(track.id) : -1;
      if (!p || position < 0) return;
      const addedAt = latest.current.details
        .get(id)
        ?.tracks.find((t) => t.track.id === track.id)?.addedAt;
      editPlaylist(
        id,
        { kind: "remove", position, trackId: track.id },
        () => deleteTrack(id, position, track.id),
        `Couldn't remove "${track.title}" from ${p.name}.`,
      );
      notify(`Removed "${track.title}" from ${p.name}`, "info", {
        label: "Undo",
        run: () =>
          addToPlaylist(id, [track], {
            position,
            quiet: true,
            ...(addedAt === undefined ? {} : { addedAt }),
          }),
      });
    },
    [editPlaylist, addToPlaylist, notify],
  );

  const moveInPlaylist = useCallback(
    (id: PlaylistId, from: number, to: number) => {
      const p = findPlaylist(latest.current, id);
      const trackId = p?.trackIds[from];
      if (!p || !trackId || from === to || to < 0 || to >= p.trackIds.length) return;
      editPlaylist(
        id,
        { kind: "move", from, to, trackId },
        () => patchTrack(id, from, { to, trackId }),
        `Couldn't move the song in ${p.name}.`,
      );
    },
    [editPlaylist],
  );

  const membership = useMemo(() => playlistsByTrack(state.playlists), [state.playlists]);

  return useMemo(
    () => ({
      state,
      reload,
      isLiked: (id: TrackId) => liked.has(id),
      toggleLike,
      moveLiked,
      playlistsWith: (id: TrackId) => membership.get(id) ?? [],
      loadPlaylist,
      createPlaylist,
      importPlaylist,
      syncPlaylist,
      renamePlaylist,
      deletePlaylist,
      addToPlaylist,
      removeFromPlaylist,
      moveInPlaylist,
    }),
    [
      state,
      reload,
      liked,
      toggleLike,
      moveLiked,
      membership,
      loadPlaylist,
      createPlaylist,
      importPlaylist,
      syncPlaylist,
      renamePlaylist,
      deletePlaylist,
      addToPlaylist,
      removeFromPlaylist,
      moveInPlaylist,
    ],
  );
}
