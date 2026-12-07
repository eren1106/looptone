import { loadTheme, type Theme } from "./storage";

/** styles.css picks its colours from data-theme. index.html sets the saved one before first paint. */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

/** Another window changed the theme, such as the main window while the mini player is open. */
export function followThemeChanges(): void {
  addEventListener("storage", () => applyTheme(loadTheme()));
}
