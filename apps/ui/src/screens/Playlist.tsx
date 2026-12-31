import type { Playlist, PlaylistId } from "@looptone/core";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { AddSongs } from "../components/AddSongs";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ListDownloadButton } from "../components/DownloadButton";
import { FindBox } from "../components/FindBox";
import { CheckIcon, MoreIcon, PenIcon, TrashIcon } from "../components/Icons";
import { ListPlayButton, ShufflePlayButton } from "../components/ListActions";
import { Menu } from "../components/Menu";
import { PlaylistCover } from "../components/PlaylistCover";
import { SongTable } from "../components/SongTable";
import { LoadError, Loading } from "../components/Status";
import { formatLength, songCount } from "../format";
import { type PlaylistLoad, useLibrary } from "../library/useLibrary";
import type { CurrentSong } from "../player/nowPlaying";
import { RadioItem } from "../player/radio";
import type { Player } from "../player/usePlayer";
import { useNavigation } from "../route";

const MAX_NAME = 200;
/** How long the new-playlist name waits after the last key before it is saved. */
const SAVE_NAME_MS = 500;

type Props = { id: PlaylistId; fresh: boolean; player: Player; nowPlaying: CurrentSong | null };

export function PlaylistScreen({ id, fresh, player, nowPlaying }: Props) {
  const { state, loadPlaylist } = useLibrary();
  const [load, setLoad] = useState<PlaylistLoad | "loading">("loading");
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the retry
  useEffect(() => {
    let live = true;
    loadPlaylist(id).then((result) => live && setLoad(result));
    return () => {
      live = false;
    };
  }, [id, attempt, loadPlaylist]);

  const playlist = state.details.get(id);
  if (playlist)
    return (
      <PlaylistView playlist={playlist} fresh={fresh} player={player} nowPlaying={nowPlaying} />
    );
  if (load === "missing")
    return (
      <div className="status">
        <p className="status-title">This playlist no longer exists.</p>
        <p className="muted">It was deleted. Your other playlists are in the sidebar.</p>
      </div>
    );
  if (load === "error")
    return (
      <LoadError
        what="this playlist"
        onRetry={() => {
          setLoad("loading");
          setAttempt((n) => n + 1);
        }}
      />
    );
  return <Loading />;
}

type ViewProps = {
  playlist: Playlist;
  fresh: boolean;
  player: Player;
  nowPlaying: CurrentSong | null;
};

function PlaylistView({ playlist, fresh, player, nowPlaying }: ViewProps) {
  const library = useLibrary();
  const navigation = useNavigation();
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const titleButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const { id, name } = playlist;
  const tracks = playlist.tracks.map((t) => t.track);
  const count = tracks.length;
  const length = formatLength(tracks.reduce((sum, t) => sum + t.durationMs, 0));
  const meta = [songCount(count), length].filter(Boolean).join(" · ");
  // A playlist plays round and round, never into autoplay suggestions.
  const play = (start: number) => player.play(tracks, start, true);

  const finishRename = (save: boolean, draft: string, refocus: boolean) => {
    if (save) library.renamePlaylist(id, draft);
    setRenaming(false);
    if (refocus) requestAnimationFrame(() => titleButton.current?.focus());
  };

  const table = (
    <SongTable
      label={`Songs in ${name}`}
      rows={playlist.tracks}
      nowPlaying={nowPlaying}
      onPlay={play}
      onRemove={(track) => library.removeFromPlaylist(id, track)}
      onMove={(from, to) => library.moveInPlaylist(id, from, to)}
      query={query}
      noMatch={`No songs in this playlist match "${query.trim()}"`}
      compact={fresh}
    />
  );

  if (fresh)
    return (
      <>
        <header className="detail-head fresh-head">
          <PlaylistCover covers={playlist.covers} songs={count} seed={id} size={200} radius={10} />
          <div className="detail-text">
            <h1 className="sr-only">New playlist</h1>
            <span className="detail-kind">Playlist</span>
            <FreshName playlist={playlist} meta={count === 0 ? "No songs yet" : meta} />
          </div>
        </header>
        <div className="list-actions">
          <ListPlayButton player={player} tracks={tracks} name={name} loop />
          {count > 0 && (
            <button
              type="button"
              className="ghost-btn done-btn"
              onClick={() => navigation.replace({ name: "playlist", id })}
            >
              Done
            </button>
          )}
        </div>
        {count > 0 && table}
        <AddSongs playlist={playlist} />
      </>
    );

  return (
    <>
      <header className="detail-head">
        <PlaylistCover covers={playlist.covers} songs={count} seed={id} size={208} radius={10} />
        <div className="detail-text">
          <span className="detail-kind">Playlist</span>
          {renaming ? (
            <RenameField name={name} onDone={finishRename} />
          ) : (
            <h1 className="detail-title playlist-title">
              <button
                ref={titleButton}
                type="button"
                className="title-btn"
                aria-describedby="rename-hint"
                onClick={() => setRenaming(true)}
              >
                {name}
                <PenIcon size={22} />
              </button>
            </h1>
          )}
          <span id="rename-hint" className="sr-only">
            Rename
          </span>
          <span className="muted">{meta}</span>
        </div>
      </header>

      <div className="list-actions">
        <ListPlayButton player={player} tracks={tracks} name={name} loop />
        <ShufflePlayButton player={player} tracks={tracks} name={name} />
        <ListDownloadButton tracks={tracks} name={name} />
        {playlist.importedFrom && (
          <button
            type="button"
            className="ghost-btn"
            disabled={syncing}
            onClick={async () => {
              setSyncing(true);
              await library.syncPlaylist(id);
              setSyncing(false);
            }}
          >
            {syncing ? "Syncing…" : "Sync YouTube playlist"}
          </button>
        )}
        <Menu
          label={`More options for ${name}`}
          className="icon-btn"
          icon={<MoreIcon />}
          menuLabel={`${name} options`}
          width={220}
          buttonRef={moreButton}
        >
          {(close) => (
            <>
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  close(false);
                  setRenaming(true);
                }}
              >
                <PenIcon size={18} />
                Rename
              </button>
              {count > 0 && <RadioItem source={{ from: "playlist", id, name }} close={close} />}
              <hr className="menu-divider" />
              <button
                type="button"
                role="menuitem"
                className="menu-item menu-danger"
                onClick={() => {
                  close(false);
                  setConfirming(true);
                }}
              >
                <TrashIcon size={18} />
                Delete playlist
              </button>
            </>
          )}
        </Menu>
        <span className="grow" />
        {count > 0 && (
          <FindBox
            id="find-in-playlist"
            label="Find in playlist"
            value={query}
            onChange={setQuery}
          />
        )}
      </div>

      {count > 0 ? (
        table
      ) : (
        <div className="status">
          <p className="status-title">This playlist is empty</p>
          <p className="muted">Find songs for it below, or add them from any song's + button.</p>
        </div>
      )}
      <AddSongs playlist={playlist} />

      <ConfirmDialog
        open={confirming}
        title={`Delete "${name}"?`}
        body="The playlist and its song order are deleted for good. The songs stay in Liked songs and your other playlists."
        confirmLabel="Delete"
        onCancel={() => {
          setConfirming(false);
          moreButton.current?.focus();
        }}
        onConfirm={() => {
          setConfirming(false);
          library.deletePlaylist(id);
          navigation.forget(id);
        }}
      />
    </>
  );
}

/** The inline rename: Enter or leaving the field saves, Escape cancels, an empty name changes nothing. */
type RenameProps = {
  name: string;
  onDone: (save: boolean, draft: string, refocus: boolean) => void;
};

function RenameField({ name, onDone }: RenameProps) {
  const [draft, setDraft] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const finish = (save: boolean, refocus: boolean) => {
    if (finished.current) return;
    finished.current = true;
    onDone(save, draft, refocus);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault();
      finish(e.key === "Enter", true);
    }
  };
  return (
    <div className="rename">
      <label htmlFor="playlist-name" className="sr-only">
        Playlist name
      </label>
      <input
        ref={input}
        id="playlist-name"
        className="rename-input"
        autoComplete="off"
        maxLength={MAX_NAME}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => finish(true, false)}
      />
      <span className="hint">Enter saves · Esc cancels</span>
    </div>
  );
}

/**
 * The name field on a playlist just made. It starts empty with the given name as its placeholder,
 * and saves a moment after typing stops. Clearing it goes back to the given name.
 */
function FreshName({ playlist, meta }: { playlist: Playlist; meta: string }) {
  const { renamePlaylist } = useLibrary();
  const [given] = useState(playlist.name);
  const [draft, setDraft] = useState("");
  /** The last name sent. A failed save is not sent again until the name changes. */
  const [sent, setSent] = useState(given);
  const input = useRef<HTMLInputElement>(null);
  const wanted = draft.trim() || given;
  const status = wanted === playlist.name ? "Saved" : wanted === sent ? "Not saved" : "Saving…";

  useEffect(() => {
    input.current?.focus();
  }, []);

  const save = () => {
    setSent(wanted);
    renamePlaylist(playlist.id, wanted);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `save` sends `wanted`
  useEffect(() => {
    if (wanted === sent) return;
    const timer = setTimeout(save, SAVE_NAME_MS);
    return () => clearTimeout(timer);
  }, [wanted, sent]);

  return (
    <>
      <label htmlFor="playlist-name" className="sr-only">
        Playlist name
      </label>
      <input
        ref={input}
        id="playlist-name"
        className="fresh-name"
        autoComplete="off"
        maxLength={MAX_NAME}
        placeholder={given}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && wanted !== sent) save();
        }}
        // Leaving the field saves at once, so Done right after typing keeps the name.
        onBlur={() => {
          if (wanted !== sent) save();
        }}
      />
      <span className="muted fresh-meta">
        {meta}
        <span aria-hidden="true">·</span>
        <span className="saved" role="status">
          {status === "Saved" && <CheckIcon size={15} />}
          {status}
        </span>
      </span>
    </>
  );
}
