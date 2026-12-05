// What the UI keeps in localStorage. Stored values can be missing, old or hand-edited,
// so every read checks the shape and falls back.
import { parseVideoId, type Track } from "@looptone/core";

const KEY = {
  started: "looptone.started",
  lastPlayed: "looptone.lastPlayed",
  volume: "looptone.volume",
} as const;

export type LastPlayed = { track: Track; positionMs: number };

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the app still works, it just forgets.
  }
}

/** True once the first song has played. Until then the app shows the first-launch screen. */
export const hasStarted = (): boolean => read(KEY.started) === true;
export const markStarted = (): void => write(KEY.started, true);

export function loadLastPlayed(): LastPlayed | null {
  const value = read(KEY.lastPlayed) as Partial<LastPlayed> | null;
  const track = value?.track;
  const valid =
    typeof track?.videoId === "string" &&
    parseVideoId(track.videoId) !== null &&
    typeof track.title === "string" &&
    Array.isArray(track.artists) &&
    typeof value?.positionMs === "number";
  return valid ? (value as LastPlayed) : null;
}

export const saveLastPlayed = (value: LastPlayed): void => write(KEY.lastPlayed, value);

export function loadVolume(): number {
  const value = read(KEY.volume);
  return typeof value === "number" && value >= 0 && value <= 1 ? value : 1;
}

export const saveVolume = (volume: number): void => write(KEY.volume, volume);
