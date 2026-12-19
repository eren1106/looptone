// The Android app's media notification and lock screen controls. The webview doesn't pass the
// Media Session on to Android, so the app adds its own bridge: the page tells it what plays
// (window.LooptoneAndroid, MediaBridge.kt), and its buttons call window.looptoneMedia.

import type { Track } from "@looptone/core";

export type AndroidMediaAction = "play" | "pause" | "next" | "previous";

declare global {
  interface Window {
    /** Present inside the Android app. */
    LooptoneAndroid?: { update: (json: string) => void };
    /** What the Android app's media buttons call. */
    looptoneMedia?: (action: AndroidMediaAction) => void;
  }
}

/** Tell the Android app what plays, or null when nothing does. Does nothing elsewhere. */
export function showOnAndroid(track: Track | null, playing: boolean): void {
  if (!window.LooptoneAndroid) return;
  window.LooptoneAndroid.update(
    JSON.stringify({
      hasTrack: track !== null,
      title: track?.title ?? "",
      artist: track?.artists.map((a) => a.name).join(", ") ?? "",
      artworkUrl: track?.artworkUrl ?? "",
      playing,
    }),
  );
}

/** Let the Android app's buttons reach `handle`. Returns the function that stops it. */
export function listenToAndroid(handle: (action: AndroidMediaAction) => void): () => void {
  if (!window.LooptoneAndroid) return () => {};
  window.looptoneMedia = handle;
  return () => {
    if (window.looptoneMedia === handle) delete window.looptoneMedia;
  };
}
