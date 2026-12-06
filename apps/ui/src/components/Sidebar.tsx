import { useState } from "react";
import { songCount } from "../format";
import { useDownloads } from "../library/useDownloads";
import { useLibrary } from "../library/useLibrary";
import { onThisComputer } from "../remote/device";
import { HomeNetworkPanel } from "../remote/HomeNetworkPanel";
import type { Route } from "../route";
import { FolderIcon, HomeIcon, LibraryIcon, Logo, PhoneIcon, PlusIcon, SearchIcon } from "./Icons";
import { DownloadedCover, LikedCover, PlaylistCover } from "./PlaylistCover";
import { SoundIcon, SoundPanel } from "./SoundPanel";

type Props = { route: Route; onNavigate: (route: Route) => void };

export function Sidebar({ route, onNavigate }: Props) {
  const { state, createPlaylist, reload } = useLibrary();
  const downloaded = useDownloads().list.filter((d) => d.status.state === "done").length;
  const [soundOpen, setSoundOpen] = useState(false);
  const [homeOpen, setHomeOpen] = useState(false);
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
      <button
        type="button"
        className="nav"
        aria-current={current("library")}
        onClick={() => onNavigate({ name: "library" })}
      >
        <LibraryIcon />
        Library
      </button>
      <button
        type="button"
        className="nav"
        aria-current={current("local")}
        onClick={() => onNavigate({ name: "local" })}
      >
        <FolderIcon />
        Local files
      </button>
      <button
        type="button"
        className="nav"
        aria-haspopup="dialog"
        onClick={() => setSoundOpen(true)}
      >
        <SoundIcon />
        Sound
      </button>
      <SoundPanel open={soundOpen} onClose={() => setSoundOpen(false)} />
      {/* Only this computer turns home network access on: the server refuses everyone else. */}
      {onThisComputer && (
        <>
          <button
            type="button"
            className="nav"
            aria-haspopup="dialog"
            onClick={() => setHomeOpen(true)}
          >
            <PhoneIcon />
            Home network
          </button>
          <HomeNetworkPanel open={homeOpen} onClose={() => setHomeOpen(false)} />
        </>
      )}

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
          Couldn't load your library.{" "}
          <button type="button" className="link-btn" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      <button
        type="button"
        className="nav nav-playlist"
        aria-current={current("liked")}
        onClick={() => onNavigate({ name: "liked" })}
      >
        <LikedCover size={44} />
        <span className="nav-text">
          <span className="nav-name ellipsis">Liked songs</span>
          <span className="nav-sub">{songCount(state.likes.length)}</span>
        </span>
      </button>
      <button
        type="button"
        className="nav nav-playlist"
        aria-current={current("downloaded")}
        onClick={() => onNavigate({ name: "downloaded" })}
      >
        <DownloadedCover size={44} />
        <span className="nav-text">
          <span className="nav-name ellipsis">Downloaded</span>
          <span className="nav-sub">{songCount(downloaded)} · plays offline</span>
        </span>
      </button>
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
