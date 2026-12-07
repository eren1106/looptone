// What the UI keeps in localStorage: this device's preferences and its resume spot. The library
// and the listening history live on the server. Stored values can be missing, old or hand-edited,
// so every read checks the shape and falls back.
import { type LastPlay, parseTrack } from "@looptone/core";

const KEY = {
  resume: "looptone.resume",
  started: "looptone.started",
  volume: "looptone.volume",
  libraryView: "looptone.libraryView",
  // index.html reads this too, to set the theme before the first paint.
  theme: "looptone.theme",
} as const;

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

export function loadVolume(): number {
  const value = read(KEY.volume);
  return typeof value === "number" && value >= 0 && value <= 1 ? value : 1;
}

export const saveVolume = (volume: number): void => write(KEY.volume, volume);

export type LibraryView = "grid" | "list";

export const loadLibraryView = (): LibraryView =>
  read(KEY.libraryView) === "list" ? "list" : "grid";
export const saveLibraryView = (view: LibraryView): void => write(KEY.libraryView, view);

/** "system" follows the device's light or dark setting. Dark until the owner picks. */
export type Theme = "dark" | "light" | "system";

export function loadTheme(): Theme {
  const value = read(KEY.theme);
  return value === "light" || value === "system" ? value : "dark";
}

export const saveTheme = (theme: Theme): void => write(KEY.theme, theme);

/** Where this device stopped: saved every few seconds while a song plays, so it survives a crash. */
export function loadResume(): LastPlay | null {
  const value = read(KEY.resume) as Partial<LastPlay> | null;
  const track = parseTrack(value?.track);
  if (!track || typeof value?.playedAt !== "number" || typeof value.positionMs !== "number")
    return null;
  return { track, playedAt: value.playedAt, positionMs: value.positionMs };
}

export const saveResume = (resume: LastPlay): void => write(KEY.resume, resume);
