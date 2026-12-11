import type { PlaylistId, StatsRange } from "@looptone/core";
import { createContext, useContext } from "react";

/** The screen in the main area. Each has its own URL: see `routeUrl` and `parseUrl`. */
export type Route =
  | { name: "home" }
  | { name: "search" }
  | { name: "library" }
  | { name: "liked" }
  | { name: "downloaded" }
  | { name: "local" }
  /** `fresh`: the playlist was just made, so its screen asks for a name and songs first. */
  | { name: "playlist"; id: PlaylistId; fresh?: boolean }
  | { name: "artist"; id: string }
  | { name: "album"; id: string }
  /** The Stats tab, totalled over `range`. */
  | { name: "stats"; range: StatsRange }
  /** "Make it yours": the languages and artists picked on first launch. */
  | { name: "taste" }
  /** No section: the section list on a phone, the first section on a wider screen. */
  | { name: "settings"; section?: SettingsSection };

export type SettingsSection = "general" | "sound" | "karaoke" | "about";

const SETTINGS_SECTIONS: readonly string[] = [
  "general",
  "sound",
  "karaoke",
  "about",
] satisfies SettingsSection[];

/** Screens whose URL is their name alone. */
const PLAIN = ["search", "library", "liked", "downloaded", "local", "taste"] as const;

/**
 * The URL of a screen. `query` is the search box's text, kept in Search's URL. A new playlist's
 * `fresh` is left out, so a reload opens it as a normal playlist.
 */
export function routeUrl(route: Route, query = ""): string {
  const id = (value: string) => encodeURIComponent(value);
  switch (route.name) {
    case "home":
      return "/";
    case "search":
      return query.trim() ? `/search?${new URLSearchParams({ q: query })}` : "/search";
    case "playlist":
    case "artist":
    case "album":
      return `/${route.name}/${id(route.id)}`;
    case "stats":
      return `/stats/${route.range}`;
    case "settings":
      return route.section ? `/settings/${route.section}` : "/settings";
    default:
      return `/${route.name}`;
  }
}

/** The screen a URL names, and the search text it carries. Null for a path that names none. */
export function parseUrl(url: { pathname: string; search: string }): {
  route: Route;
  query: string;
} | null {
  let parts: string[];
  try {
    parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null; // A malformed %-escape.
  }
  const [name = "", value, extra] = parts;
  if (extra !== undefined) return null;
  const query = name === "search" ? (new URLSearchParams(url.search).get("q") ?? "") : "";
  const route = ((): Route | null => {
    if (name === "") return { name: "home" };
    if (value === undefined && (PLAIN as readonly string[]).includes(name))
      return { name: name as (typeof PLAIN)[number] };
    if (name === "settings") {
      if (value === undefined) return { name: "settings" };
      return SETTINGS_SECTIONS.includes(value)
        ? { name: "settings", section: value as SettingsSection }
        : null;
    }
    if (value === undefined) return null;
    if (name === "playlist") return { name: "playlist", id: value as PlaylistId };
    if (name === "artist" || name === "album") return { name, id: value };
    if (name === "stats") {
      if (value === "week" || value === "month" || value === "all")
        return { name: "stats", range: value };
      return /^\d{4}$/.test(value) ? { name: "stats", range: Number(value) } : null;
    }
    return null;
  })();
  return route && { route, query };
}

export type Navigation = {
  /** Open a screen on top of the current one. Back returns. */
  open: (to: Route) => void;
  /** Swap the current screen for another, as Done does on a new playlist. */
  replace: (to: Route) => void;
  /** A playlist was deleted: its screens leave the history. */
  forget: (id: PlaylistId) => void;
};

export const NavigationContext = createContext<Navigation | null>(null);

/** For menus and buttons deep in the tree that open a screen. */
export function useNavigation(): Navigation {
  const navigation = useContext(NavigationContext);
  if (!navigation) throw new Error("useNavigation needs a NavigationContext");
  return navigation;
}
