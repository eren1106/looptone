import { inIosApp } from "./platform";
import { loadTheme, type Theme } from "./storage";

const phoneIsDark = () => window.matchMedia("(prefers-color-scheme: dark)");

/** Now Playing, which is dark in every theme, covers the screen up to the phone's clock. */
let covered = false;

/** styles.css picks its colours from data-theme. index.html sets the saved one before first paint. */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  matchPhone();
}

export function setCovered(now: boolean): void {
  covered = now;
  matchPhone();
}

/** Another window changed the theme, such as the main window while the mini player is open. */
export function followThemeChanges(): void {
  addEventListener("storage", () => applyTheme(loadTheme()));
  phoneIsDark().addEventListener("change", matchPhone);
  matchPhone();
}

/**
 * Tell a phone's app what is behind its clock: on dark the clock must be white, and black on light. By
 * itself the clock follows the phone's theme and not the page's. Does nothing elsewhere.
 */
function matchPhone(): void {
  const theme = loadTheme();
  const dark = covered || theme === "dark" || (theme === "system" && phoneIsDark().matches);
  window.LooptoneAndroid?.darkBehindClock(dark);
  // An iPhone's keyboard takes the theme too.
  if (inIosApp) void window.__TAURI_INTERNALS__?.invoke("match_page", { theme, dark });
}
