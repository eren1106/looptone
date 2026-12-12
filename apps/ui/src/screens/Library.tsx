import type { Track } from "@looptone/core";
import { useState } from "react";
import { getPlaylist } from "../api";
import { FindBox } from "../components/FindBox";
import {
  DownloadIcon,
  FolderIcon,
  GridIcon,
  ListIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SettingsIcon,
  SortIcon,
} from "../components/Icons";
import { LikedCover, PlaylistCover } from "../components/PlaylistCover";
import { LoadError, Loading } from "../components/Status";
import { formatAgo, songCount } from "../format";
import {
  arrangeLibrary,
  type LibrarySort,
  NEXT_SORT,
  type Shelf,
  SORT_LABEL,
  shelfName,
} from "../library/arrange";
import { useLibrary } from "../library/useLibrary";
import { inAndroidApp } from "../platform";
import { usePaused } from "../player/nowPlaying";
import type { Notify, Player } from "../player/usePlayer";
import { useNavigation } from "../route";
import { type LibraryView, loadLibraryView, saveLibraryView } from "../storage";

type Props = { player: Player; notify: Notify };

/** Liked songs and every playlist, as cards or as a list. */
export function LibraryScreen({ player, notify }: Props) {
  const library = useLibrary();
  const navigation = useNavigation();
  const { state } = library;
  const paused = usePaused(player.audio);
  const queuedIds = player.state.queue.items
    .filter((t) => !player.state.suggested.has(t))
    .map((t) => t.id);
  /** The queue holds this shelf's songs, in its order: its button pauses and resumes. */
  const queued = (shelf: Shelf) => {
    const ids =
      shelf.kind === "liked" ? state.likes.map((l) => l.track.id) : shelf.playlist.trackIds;
    return (
      ids.length > 0 && ids.length === queuedIds.length && ids.every((id, i) => id === queuedIds[i])
    );
  };
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<LibrarySort>("recent");
  const [view, setView] = useState<LibraryView>(loadLibraryView);
  const shelves = arrangeLibrary(state.playlists, state.likes, sort, query);
  const now = Date.now();

  const changeView = (next: LibraryView) => {
    setView(next);
    saveLibraryView(next);
  };

  const newPlaylist = async () => {
    const playlist = await library.createPlaylist();
    if (playlist) navigation.open({ name: "playlist", id: playlist.id, fresh: true });
  };

  const open = (shelf: Shelf) =>
    navigation.open(
      shelf.kind === "liked" ? { name: "liked" } : { name: "playlist", id: shelf.playlist.id },
    );

  const play = async (shelf: Shelf) => {
    if (queued(shelf)) return player.togglePlay();
    let tracks: Track[];
    if (shelf.kind === "liked") tracks = state.likes.map((l) => l.track);
    else {
      try {
        tracks = (await getPlaylist(shelf.playlist.id))?.tracks.map((t) => t.track) ?? [];
      } catch {
        notify(
          `Couldn't play ${shelf.playlist.name}. Check that the Looptone server is running.`,
          "error",
        );
        return;
      }
    }
    if (tracks.length > 0)
      player.dispatch({ type: "playNow", tracks, start: 0, loop: shelf.kind === "playlist" });
  };

  const songs = (shelf: Shelf) =>
    shelf.kind === "liked" ? shelf.songs : shelf.playlist.trackIds.length;
  const updated = (shelf: Shelf) =>
    shelf.kind === "liked" ? shelf.updatedAt : shelf.playlist.updatedAt;
  const cover = (shelf: Shelf, size?: number) =>
    shelf.kind === "liked" ? (
      <LikedCover radius={size ? 6 : 8} {...(size ? { size } : {})} />
    ) : (
      <PlaylistCover
        covers={shelf.playlist.covers}
        songs={shelf.playlist.trackIds.length}
        seed={shelf.playlist.id}
        radius={size ? 6 : 8}
        {...(size ? { size } : {})}
      />
    );

  return (
    <>
      <div className="library-head">
        <h1 className="library-title">Library</h1>
        <button type="button" className="white-pill" onClick={newPlaylist}>
          <PlusIcon />
          New playlist
        </button>
      </div>

      {/* At phone width the sidebar is hidden: what only it led to is here. */}
      <nav className="library-more" aria-label="More in your library">
        <button
          type="button"
          className="chip-btn"
          onClick={() => navigation.open({ name: "downloaded" })}
        >
          <DownloadIcon />
          Downloaded
        </button>
        {!inAndroidApp && (
          <button
            type="button"
            className="chip-btn"
            onClick={() => navigation.open({ name: "local" })}
          >
            <FolderIcon />
            Local files
          </button>
        )}
        <button
          type="button"
          className="chip-btn"
          onClick={() => navigation.open({ name: "settings" })}
        >
          <SettingsIcon />
          Settings
        </button>
      </nav>

      <div className="library-tools">
        <FindBox id="find-in-library" label="Find in library" value={query} onChange={setQuery} />
        <span className="grow" />
        <button
          type="button"
          className="chip-btn"
          aria-label={`Sort by ${SORT_LABEL[sort]}. Change sort`}
          onClick={() => setSort(NEXT_SORT[sort])}
        >
          <SortIcon />
          {SORT_LABEL[sort]}
        </button>
        <fieldset className="view-toggle" aria-label="View">
          <button
            type="button"
            aria-label="Grid view"
            aria-pressed={view === "grid"}
            onClick={() => changeView("grid")}
          >
            <GridIcon />
          </button>
          <button
            type="button"
            aria-label="List view"
            aria-pressed={view === "list"}
            onClick={() => changeView("list")}
          >
            <ListIcon />
          </button>
        </fieldset>
      </div>

      {state.status === "loading" && <Loading />}
      {state.status === "error" && <LoadError what="your library" onRetry={library.reload} />}
      {state.status === "ready" && shelves.length === 0 && (
        <div className="status">
          <p className="status-title">Nothing in your library matches "{query.trim()}"</p>
          <p className="muted">Check the spelling, or make a new playlist.</p>
        </div>
      )}

      {state.status === "ready" && shelves.length > 0 && view === "grid" && (
        <div className="card-grid">
          {query.trim() === "" && (
            <button type="button" className="lib-new" onClick={newPlaylist}>
              <PlusIcon size={32} />
              New playlist
            </button>
          )}
          {shelves.map((shelf) => {
            const name = shelfName(shelf);
            const count = songs(shelf);
            const playing = queued(shelf) && !paused;
            return (
              <div key={shelf.kind === "liked" ? "liked" : shelf.playlist.id} className="lib-card">
                <button type="button" className="card lib-open" onClick={() => open(shelf)}>
                  {cover(shelf)}
                  <span className="card-title ellipsis">{name}</span>
                  <span className="card-sub ellipsis">Playlist · {songCount(count)}</span>
                </button>
                {count > 0 && (
                  <button
                    type="button"
                    className="lib-play"
                    aria-label={playing ? `Pause ${name}` : `Play ${name}`}
                    data-playing={playing || undefined}
                    onClick={() => play(shelf)}
                  >
                    {playing ? <PauseIcon size={22} /> : <PlayIcon size={22} />}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {state.status === "ready" && shelves.length > 0 && view === "list" && (
        <div className="lib-table">
          <div className="lib-grid lib-head" aria-hidden="true">
            <span>Name</span>
            <span className="lib-meta">Type</span>
            <span className="lib-meta">Songs</span>
            <span className="lib-meta">Updated</span>
          </div>
          <ul className="lib-list">
            {shelves.map((shelf) => {
              const at = updated(shelf);
              return (
                <li key={shelf.kind === "liked" ? "liked" : shelf.playlist.id}>
                  <button type="button" className="lib-grid lib-row" onClick={() => open(shelf)}>
                    <span className="song-title">
                      {cover(shelf, 44)}
                      <span className="track-title ellipsis">{shelfName(shelf)}</span>
                    </span>
                    <span className="lib-meta">Playlist</span>
                    <span className="lib-meta">{songCount(songs(shelf))}</span>
                    <span className="lib-meta">{at === null ? "" : formatAgo(at, now)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}
