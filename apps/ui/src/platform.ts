// Where the page runs: in a browser, in the desktop app, or in the Android or iPhone app. The apps are
// Tauri apps, which put __TAURI_INTERNALS__ on the window; a phone's webview says which one it is.

// Not in TypeScript's DOM types.
declare global {
  interface Window {
    /** Present inside the Looptone apps. */
    __TAURI_INTERNALS__?: {
      invoke: (command: string, args?: object, options?: object) => Promise<unknown>;
    };
  }
}

// Not "in window": the tests have none.
const inApp = "__TAURI_INTERNALS__" in globalThis;

const agent = navigator.userAgent;

/** Used with a finger, so the keyboard is on the screen too: a phone or a tablet. */
export const touchScreen = globalThis.matchMedia?.("(pointer: coarse)").matches ?? false;

/**
 * Inside the iPhone app. Apple's own player plays the songs there, since iOS stops a page's sound when
 * the screen locks, and that player has no equalizer. An iPad calls itself a Mac.
 */
export const inIosApp =
  inApp && (/iPhone|iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1));

/** Android, in the app or its browser: its Back button closes what is open before it leaves a screen. */
export const onAndroid = /Android/i.test(agent);

/**
 * Inside the Android or iPhone app. A phone has no mini player window, no file manager to show a file in, no
 * folders of music the app can scan, and only the light model for karaoke: the others are slower
 * than the song there.
 */
export const inPhoneApp = inIosApp || (inApp && onAndroid);

/**
 * Whether songs made for karaoke are kept. They are saved as Ogg files, which an iPhone's player can't
 * play, so there a song is made again each time.
 */
export const savesKaraoke = !inIosApp;

/** What to do when the server doesn't answer. In a phone's app it is a part of the app. */
export const CHECK_SERVER = inPhoneApp
  ? "Close Looptone and open it again."
  : "Check that the Looptone server is running.";

/** Inside the desktop app, where the mini player is a window of its own that the app opens. */
export const inDesktopApp = inApp && !inPhoneApp;

/** The newer Looptone the desktop app installs when it closes, or null when there is none. */
export async function readyUpdate(): Promise<string | null> {
  if (!inDesktopApp) return null;
  return ((await window.__TAURI_INTERNALS__?.invoke("ready_update")) as string | null) ?? null;
}

/** Install that newer Looptone now, and open it. */
export const restartToUpdate = () => window.__TAURI_INTERNALS__?.invoke("restart_to_update");
