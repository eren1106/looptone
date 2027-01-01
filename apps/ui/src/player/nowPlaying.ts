import type { TrackId } from "@looptone/core";
import { useCallback, useSyncExternalStore } from "react";
import type { PlayerAudio } from "./output";

/** The song loaded in the player, and whether it is paused. */
export type CurrentSong = { id: TrackId; paused: boolean };

// timeupdate catches a deck swap mid-crossfade. The snapshot is one boolean, so the clock ticking
// costs a comparison, not a re-render.
const EVENTS = ["play", "pause", "playing", "ended", "emptied", "timeupdate"];

/** Re-render only when the audio pauses or plays, not as the clock ticks. */
export function usePaused(audio: PlayerAudio): boolean {
  const subscribe = useCallback(
    (changed: () => void) => {
      for (const name of EVENTS) audio.addEventListener(name, changed);
      return () => {
        for (const name of EVENTS) audio.removeEventListener(name, changed);
      };
    },
    [audio],
  );
  return useSyncExternalStore(subscribe, () => audio.paused);
}

/** Whether this song is the one loaded and it is playing, not paused. */
export const isPlaying = (nowPlaying: CurrentSong | null, id: TrackId): boolean =>
  nowPlaying?.id === id && !nowPlaying.paused;
