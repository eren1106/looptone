import type { SavedTrack, Track, VideoId } from "@looptone/core";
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
import { deleteLike, getLikes, putLike } from "../api";
import type { Notify } from "../player/usePlayer";
import { initialLibrary, type LibraryState, libraryReducer } from "./state";
import { createWrites } from "./writes";

const OFFLINE = "Check that the Looptone server is running.";

export type Library = {
  state: LibraryState;
  isLiked: (id: VideoId) => boolean;
  toggleLike: (track: Track) => void;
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

  useEffect(() => {
    let live = true;
    getLikes().then(
      (likes) => live && dispatch({ type: "loaded", likes }),
      () => live && dispatch({ type: "failed" }),
    );
    return () => {
      live = false;
    };
  }, []);

  const liked = useMemo(() => new Set(state.likes.map((l) => l.track.videoId)), [state.likes]);

  const like = useCallback(
    (track: Track, likedAt?: number) => {
      const saved: SavedTrack = { track, addedAt: likedAt ?? Date.now() };
      dispatch({ type: "like", saved });
      writes
        .run(`like:${track.videoId}`, () =>
          putLike(likedAt === undefined ? { track } : { track, likedAt }),
        )
        .then((r) => {
          if (!r.last) return;
          if (r.ok) dispatch({ type: "like", saved: r.value });
          else {
            dispatch({ type: "unlike", videoId: track.videoId });
            notify(`Couldn't add "${track.title}" to Liked songs. ${OFFLINE}`, "error");
          }
        });
    },
    [writes, notify],
  );

  const unlike = useCallback(
    (saved: SavedTrack) => {
      const { track } = saved;
      dispatch({ type: "unlike", videoId: track.videoId });
      notify(`Removed "${track.title}" from Liked songs`, "info", {
        label: "Undo",
        run: () => like(track, saved.addedAt),
      });
      writes
        .run(`like:${track.videoId}`, () => deleteLike(track.videoId))
        .then((r) => {
          if (!r.last || r.ok) return;
          dispatch({ type: "like", saved });
          notify(`Couldn't remove "${track.title}" from Liked songs. ${OFFLINE}`, "error");
        });
    },
    [writes, notify, like],
  );

  const toggleLike = useCallback(
    (track: Track) => {
      const saved = latest.current.likes.find((l) => l.track.videoId === track.videoId);
      if (saved) unlike(saved);
      else {
        like(track);
        notify(`Added "${track.title}" to Liked songs`);
      }
    },
    [like, unlike, notify],
  );

  return useMemo(
    () => ({ state, isLiked: (id: VideoId) => liked.has(id), toggleLike }),
    [state, liked, toggleLike],
  );
}
