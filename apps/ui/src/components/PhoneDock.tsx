import { current } from "@looptone/core";
import { artistNames } from "../format";
import { useAudioState } from "../player/useAudioState";
import type { Player } from "../player/usePlayer";
import type { Route } from "../route";
import { Cover } from "./Cover";
import {
  HomeIcon,
  LibraryIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  SearchIcon,
  SettingsIcon,
  StatsIcon,
} from "./Icons";

/** Screens the Library tab leads to: it stays lit on each. */
const IN_LIBRARY = new Set<Route["name"]>(["library", "liked", "downloaded", "local", "playlist"]);

type Props = {
  player: Player;
  route: Route;
  /** Now Playing lies over it. */
  covered: boolean;
  onNavigate: (route: Route) => void;
  onOpenNowPlaying: () => void;
};

/**
 * At phone width, in place of the sidebar and the player bar: the song playing, docked above five
 * tabs at the bottom, inside thumb reach. Hidden on wider screens by CSS.
 */
export function PhoneDock({ player, route, covered, onNavigate, onOpenNowPlaying }: Props) {
  const tab = (name: "home" | "search" | "library" | "stats" | "settings") =>
    (name === "library" ? IN_LIBRARY.has(route.name) : route.name === name) ? "page" : undefined;
  return (
    <div className="dock" inert={covered}>
      <MiniBar player={player} onOpen={onOpenNowPlaying} />
      <nav className="dock-tabs" aria-label="Main">
        <button
          type="button"
          className="dock-tab"
          aria-current={tab("home")}
          onClick={() => onNavigate({ name: "home" })}
        >
          <HomeIcon />
          Home
        </button>
        <button
          type="button"
          className="dock-tab"
          aria-current={tab("search")}
          onClick={() => onNavigate({ name: "search" })}
        >
          <SearchIcon />
          Search
        </button>
        <button
          type="button"
          className="dock-tab"
          aria-current={tab("library")}
          onClick={() => onNavigate({ name: "library" })}
        >
          <LibraryIcon />
          Library
        </button>
        <button
          type="button"
          className="dock-tab"
          aria-current={tab("stats")}
          onClick={() => onNavigate({ name: "stats", range: "month" })}
        >
          <StatsIcon />
          Stats
        </button>
        <button
          type="button"
          className="dock-tab"
          aria-current={tab("settings")}
          onClick={() => onNavigate({ name: "settings" })}
        >
          <SettingsIcon />
          Settings
        </button>
      </nav>
    </div>
  );
}

/** The song playing, with play and next. Tapping the song opens Now Playing. */
function MiniBar({ player, onOpen }: { player: Player; onOpen: () => void }) {
  const { state, dispatch, audio, togglePlay } = player;
  const track = current(state.queue);
  const now = useAudioState(audio);
  if (!track) return null;
  const durationMs = now.durationMs || track.durationMs;
  const progress = durationMs > 0 ? Math.min(1, now.currentMs / durationMs) : 0;
  return (
    <div className="dock-player">
      <span className="dock-progress" style={{ transform: `scaleX(${progress})` }} />
      <button type="button" className="dock-song" onClick={onOpen}>
        <span className="sr-only">Open Now Playing: </span>
        <Cover src={track.artworkUrl} seed={track.id} size={40} />
        <span className="track-text">
          <span className="track-title ellipsis">{track.title}</span>
          <span className="track-artist ellipsis">{artistNames(track)}</span>
        </span>
      </button>
      <button
        type="button"
        className="icon-btn dock-btn"
        aria-label={now.paused ? "Play" : "Pause"}
        aria-busy={now.loading}
        onClick={togglePlay}
      >
        {now.paused ? <PlayIcon size={22} /> : <PauseIcon size={22} />}
      </button>
      <button
        type="button"
        className="icon-btn dock-btn"
        aria-label="Next"
        onClick={() => dispatch({ type: "next" })}
      >
        <NextIcon />
      </button>
    </div>
  );
}
