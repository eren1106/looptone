import type { SavedTrack, VideoId } from "@looptone/core";

/** The library as the UI shows it: the server's copy, with the user's latest edits already applied. */
export type LibraryState = {
  readonly status: "loading" | "ready" | "error";
  /** Newest first. */
  readonly likes: readonly SavedTrack[];
};

export type LibraryAction =
  | { type: "loaded"; likes: readonly SavedTrack[] }
  | { type: "failed" }
  /** Add or replace a liked song. Its date decides its place. */
  | { type: "like"; saved: SavedTrack }
  | { type: "unlike"; videoId: VideoId };

export const initialLibrary: LibraryState = { status: "loading", likes: [] };

export function libraryReducer(s: LibraryState, a: LibraryAction): LibraryState {
  switch (a.type) {
    case "loaded":
      return { ...s, status: "ready", likes: a.likes };
    case "failed":
      return { ...s, status: "error" };
    case "like": {
      const others = s.likes.filter((l) => l.track.videoId !== a.saved.track.videoId);
      return { ...s, likes: [...others, a.saved].sort((x, y) => y.addedAt - x.addedAt) };
    }
    case "unlike":
      return { ...s, likes: s.likes.filter((l) => l.track.videoId !== a.videoId) };
  }
}
