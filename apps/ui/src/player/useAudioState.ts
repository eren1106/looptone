import { useEffect, useState } from "react";
import type { PlayerAudio } from "./output";

export type AudioState = {
  paused: boolean;
  /** Asked to play, but waiting for audio data. */
  loading: boolean;
  currentMs: number;
  /** 0 until the stream reports its length. */
  durationMs: number;
  volume: number;
  muted: boolean;
};

const EVENTS = [
  "play",
  "pause",
  "playing",
  "waiting",
  "canplay",
  "timeupdate",
  "durationchange",
  "volumechange",
  // A jump shows at once: currentTime is the new spot as soon as seeking starts, while seeked waits
  // for the sound there, which takes seconds on a song streamed from YouTube.
  "seeking",
  "seeked",
  "loadstart",
  "emptied",
  "error",
];

function snapshot(audio: PlayerAudio): AudioState {
  return {
    paused: audio.paused,
    loading: !audio.paused && !audio.error && audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA,
    currentMs: audio.currentTime * 1000,
    durationMs: Number.isFinite(audio.duration) ? audio.duration * 1000 : 0,
    volume: audio.volume,
    muted: audio.muted,
  };
}

/** Re-render with the audio element's state as it plays. */
export function useAudioState(audio: PlayerAudio): AudioState {
  const [state, setState] = useState(() => snapshot(audio));
  useEffect(() => {
    const update = () => setState(snapshot(audio));
    for (const name of EVENTS) audio.addEventListener(name, update);
    return () => {
      for (const name of EVENTS) audio.removeEventListener(name, update);
    };
  }, [audio]);
  return state;
}
