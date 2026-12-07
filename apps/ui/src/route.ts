import type { Mix, PlaylistId, StatsRange } from "@looptone/core";
import { createContext, useContext } from "react";

/** The screen in the main area. The app keeps it in state; there are no URLs. */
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
  /** A mix from Home. It lives only as long as the day it was made for, so it travels whole. */
  | { name: "mix"; mix: Mix }
  /** The Stats tab, totalled over `range`. */
  | { name: "stats"; range: StatsRange }
  /** "Make it yours": the languages and artists picked on first launch. */
  | { name: "taste" }
  /** No section: the section list on a phone, the first section on a wider screen. */
  | { name: "settings"; section?: SettingsSection };

export type SettingsSection = "general" | "sound" | "about";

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
