import { songCount } from "../format";
import { useLibrary } from "../library/useLibrary";
import type { Route } from "../route";
import { HomeIcon, Logo, PlusIcon, SearchIcon } from "./Icons";
import { PlaylistCover } from "./PlaylistCover";

type Props = { route: Route; onNavigate: (route: Route) => void };

export function Sidebar({ route, onNavigate }: Props) {
  const { state, createPlaylist } = useLibrary();
  const current = (name: Route["name"]) => (route.name === name ? "page" : undefined);
  const newPlaylist = async () => {
    const playlist = await createPlaylist();
    if (playlist) onNavigate({ name: "playlist", id: playlist.id, fresh: true });
  };

  return (
    <nav className="sidebar panel scroll" aria-label="Main">
      <div className="sidebar-logo">
        <Logo />
      </div>
      <button
        type="button"
        className="nav"
        aria-current={current("home")}
        onClick={() => onNavigate({ name: "home" })}
      >
        <HomeIcon />
        Home
      </button>
      <button
        type="button"
        className="nav"
        aria-current={current("search")}
        aria-keyshortcuts="Control+K"
        onClick={() => onNavigate({ name: "search" })}
      >
        <SearchIcon />
        <span className="grow">Search</span>
        <kbd className="key">Ctrl K</kbd>
      </button>

      <hr className="sidebar-divider" />
      <div className="sidebar-head">
        <h2 className="sidebar-title">Playlists</h2>
        <button
          type="button"
          className="icon-btn sidebar-add"
          aria-label="New playlist"
          title="New playlist"
          onClick={newPlaylist}
        >
          <PlusIcon />
        </button>
      </div>
      {state.status === "error" && (
        <p className="sidebar-note">
          Couldn't load your playlists. Is the Looptone server running?
        </p>
      )}
      {state.playlists.map((p) => {
        const here = route.name === "playlist" && route.id === p.id;
        return (
          <button
            key={p.id}
            type="button"
            className="nav nav-playlist"
            aria-current={here ? "page" : undefined}
            onClick={() => onNavigate({ name: "playlist", id: p.id })}
          >
            <PlaylistCover covers={p.covers} songs={p.trackIds.length} seed={p.id} size={44} />
            <span className="nav-text">
              <span className="nav-name ellipsis">{p.name}</span>
              <span className="nav-sub">{songCount(p.trackIds.length)}</span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}
