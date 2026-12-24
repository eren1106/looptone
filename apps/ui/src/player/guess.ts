// A song streamed from YouTube can't start before the server has its URL, which takes seconds when
// yt-dlp has to find it. These get the URL of a song the user is likely to press next, so that it
// starts at once.
import { type Track, type TrackId, videoIdOf } from "@looptone/core";
import { useEffect } from "react";
import { prefetch } from "../api";

/** A pointer that rests on a song this long may press it. Passing over a list never does. */
const REST_MS = 150;
/** A song on show for this long is one the user can go for. Typing on replaces it sooner. */
const SHOWN_MS = 500;

let last: TrackId | null = null;

function guess(id: TrackId): void {
  const videoId = videoIdOf(id);
  if (!videoId || id === last) return;
  last = id;
  prefetch([videoId], true);
}

let resting: ReturnType<typeof setTimeout> | undefined;
const leave = () => clearTimeout(resting);

/** Handlers for a song's row or tile. A finger has no rest before its press, so touch is left out. */
export const guessOnRest = (track: Track) => ({
  onPointerEnter: (e: { pointerType: string }) => {
    leave();
    if (e.pointerType !== "touch") resting = setTimeout(() => guess(track.id), REST_MS);
  },
  onPointerLeave: leave,
});

/** The song behind the screen's main Play button, while the screen shows it. */
export function useGuess(track: Track | null | undefined): void {
  const id = track?.id;
  useEffect(() => {
    if (!id) return;
    const timer = setTimeout(() => guess(id), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [id]);
}
