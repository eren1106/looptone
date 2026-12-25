// Where the page runs: in a browser, in the desktop app, or in the Android app. Both apps are Tauri
// apps, which put __TAURI_INTERNALS__ on the window; Android's webview says Android in its name.

// Not in TypeScript's DOM types.
declare global {
  interface Window {
    /** Present inside the Looptone desktop and Android apps. */
    __TAURI_INTERNALS__?: { invoke: (command: string, args?: object) => Promise<unknown> };
  }
}

const inApp = "__TAURI_INTERNALS__" in window;

/**
 * Inside the Android app. A phone has no mini player window, no file manager to show a file in,
 * no folders of music the app can scan, and karaoke isn't tried there yet.
 */
export const inAndroidApp = inApp && /Android/i.test(navigator.userAgent);

/** Inside the desktop app, where the mini player is a window of its own that the app opens. */
export const inDesktopApp = inApp && !inAndroidApp;

/** The newer Looptone the desktop app installs when it closes, or null when there is none. */
export async function readyUpdate(): Promise<string | null> {
  if (!inDesktopApp) return null;
  return ((await window.__TAURI_INTERNALS__?.invoke("ready_update")) as string | null) ?? null;
}

/** Install that newer Looptone now, and open it. */
export const restartToUpdate = () => window.__TAURI_INTERNALS__?.invoke("restart_to_update");
