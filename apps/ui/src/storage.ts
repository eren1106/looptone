// What the UI keeps in localStorage: this device's preferences. The library and the resume
// position live on the server. Stored values can be missing, old or hand-edited, so every read
// checks the shape and falls back.

const KEY = {
  started: "looptone.started",
  volume: "looptone.volume",
  libraryView: "looptone.libraryView",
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
