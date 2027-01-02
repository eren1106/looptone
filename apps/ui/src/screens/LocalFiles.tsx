import type { LocalLibrary } from "@looptone/core";
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { FolderRefused, getLocal, postScan, putMusicFolders } from "../api";
import { FindBox } from "../components/FindBox";
import { CloseIcon } from "../components/Icons";
import { ListMenu, ListPlayButton, ShufflePlayButton } from "../components/ListActions";
import { LocalCover } from "../components/PlaylistCover";
import { SongTable } from "../components/SongTable";
import { LoadError, Loading } from "../components/Status";
import { formatLength, songCount } from "../format";
import { LIST_NAME } from "../library/arrange";
import { createMoves } from "../library/moves";
import { moveAbove } from "../library/order";
import { scanText } from "../library/scan";
import { createWrites } from "../library/writes";
import { CHECK_SERVER } from "../platform";
import type { CurrentSong } from "../player/nowPlaying";
import type { Notify, Player } from "../player/usePlayer";

const NAME = LIST_NAME.local;
/** How often the screen asks how a running scan goes. */
const POLL_MS = 1000;

type Props = { player: Player; nowPlaying: CurrentSong | null; notify: Notify };

/** Songs from the user's own music folders, and the setting that names those folders. */
export function LocalFilesScreen({ player, nowPlaying, notify }: Props) {
  const [local, setLocal] = useState<LocalLibrary | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");

  // Every answer gets a number, so a poll sent before a folder change can't put the old folders back.
  const latest = useRef(0);
  const show = useCallback((state: LocalLibrary) => {
    latest.current++;
    setLocal(state);
  }, []);
  const [writes] = useState(createWrites);
  const load = useCallback(() => {
    const asked = ++latest.current;
    writes.readAll(getLocal).then(
      (state) => {
        if (asked !== latest.current) return;
        setLocal(state);
        setFailed(false);
      },
      () => asked === latest.current && setFailed(true),
    );
  }, [writes]);
  useEffect(load, [load]);

  const move = useMemo(
    () =>
      createMoves({
        list: "local",
        writes,
        notify,
        show: (id, above) => {
          latest.current++;
          setLocal((shown) => shown && { ...shown, tracks: moveAbove(shown.tracks, id, above) });
        },
        reload: load,
      }),
    [writes, notify, load],
  );

  const scanning = Boolean(local?.scanning);
  useEffect(() => {
    if (!scanning) return;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [scanning, load]);

  if (!local)
    return failed ? (
      <LoadError
        what="your local files"
        onRetry={() => {
          setFailed(false);
          load();
        }}
      />
    ) : (
      <Loading />
    );

  const tracks = local.tracks.map((t) => t.track);
  const length = formatLength(tracks.reduce((sum, t) => sum + t.durationMs, 0));

  return (
    <>
      <header className="detail-head">
        <LocalCover size={208} radius={10} />
        <div className="detail-text">
          <span className="detail-kind">Playlist</span>
          <h1 className="detail-title playlist-title">{NAME}</h1>
          <span className="muted">
            {[songCount(tracks.length), length].filter(Boolean).join(" · ")}
          </span>
        </div>
      </header>

      <Folders local={local} onChange={show} />

      {tracks.length > 0 && (
        <>
          <div className="list-actions">
            <ListPlayButton player={player} tracks={tracks} name={NAME} loop />
            <ShufflePlayButton player={player} tracks={tracks} name={NAME} />
            <ListMenu list="local" name={NAME} />
            <span className="grow" />
            <FindBox
              id="find-in-local"
              label="Find in local files"
              value={query}
              onChange={setQuery}
            />
          </div>
          <SongTable
            label={NAME}
            rows={local.tracks}
            nowPlaying={nowPlaying}
            onPlay={(start) => player.play(tracks, start, true)}
            onMove={(from, to) => move(tracks, from, to)}
            query={query}
            noMatch={`No local files match "${query.trim()}"`}
          />
        </>
      )}
      {tracks.length === 0 && local.folders.length > 0 && !local.scanning && (
        <div className="status">
          <p className="status-title">No songs in these folders</p>
          <p className="muted">
            Looptone looks for MP3, M4A, AAC, FLAC, OGG, Opus and WAV files, in subfolders too.
          </p>
        </div>
      )}
    </>
  );
}

type FoldersProps = { local: LocalLibrary; onChange: (local: LocalLibrary) => void };

/**
 * The music folders setting. The server reads the folders, so the user types a path on the computer
 * that runs Looptone; the desktop app will offer a folder picker instead.
 */
function Folders({ local, onChange }: FoldersProps) {
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hint = useId();
  const status = scanText(local, Date.now());

  const save = async (folders: string[]): Promise<boolean> => {
    setSaving(true);
    try {
      onChange(await putMusicFolders({ folders }));
      setProblem("");
      return true;
    } catch (e) {
      setProblem(
        e instanceof FolderRefused ? e.message : `Couldn't save the folders. ${CHECK_SERVER}`,
      );
      return false;
    } finally {
      setSaving(false);
    }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const folder = draft.trim();
    if (!folder) return;
    if (await save([...local.folders, folder])) setDraft("");
    else input.current?.focus();
  };

  const rescan = () =>
    postScan().then(onChange, () => setProblem(`Couldn't start a scan. ${CHECK_SERVER}`));

  return (
    <section className="folders" aria-labelledby="folders-title">
      <h2 id="folders-title" className="section-title">
        Music folders
      </h2>
      {local.folders.length > 0 && (
        <ul className="folder-list">
          {local.folders.map((folder) => (
            <li key={folder} className="folder-row">
              <span className="folder-text">
                <span className="folder-path ellipsis" title={folder}>
                  {folder}
                </span>
                {local.lastScan?.unreadable.includes(folder) && (
                  <span className="folder-note">
                    Couldn't read this folder. If it is on a drive that is not plugged in, plug it
                    in and scan again. Its songs are kept until then.
                  </span>
                )}
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove ${folder}`}
                title="Remove folder"
                disabled={saving}
                onClick={() => save(local.folders.filter((f) => f !== folder))}
              >
                <CloseIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="folder-form" onSubmit={add}>
        <label htmlFor="folder-path" className="folder-label">
          Add a folder
        </label>
        <div className="folder-field">
          <input
            ref={input}
            id="folder-path"
            className="folder-input"
            autoComplete="off"
            spellCheck={false}
            placeholder="C:\Users\you\Music"
            aria-describedby={hint}
            aria-invalid={problem !== ""}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="white-pill" disabled={saving || !draft.trim()}>
            Add
          </button>
        </div>
        <p id={hint} className="hint">
          Type the full path of a folder on the computer that runs Looptone, such as
          C:\Users\you\Music or /home/you/Music. Looptone plays the songs in it and in its
          subfolders.
        </p>
        {problem && (
          <p className="folder-problem" role="alert">
            {problem}
          </p>
        )}
      </form>
      {local.folders.length > 0 && (
        <div className="folder-scan">
          <span className="muted" role="status">
            {status}
          </span>
          <button
            type="button"
            className="ghost-btn done-btn"
            disabled={local.scanning !== null}
            onClick={rescan}
          >
            Scan again
          </button>
        </div>
      )}
    </section>
  );
}
