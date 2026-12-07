import type { SavedTrack, Track, TrackId } from "@looptone/core";
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { artistNames, formatAgo, formatDuration } from "../format";
import { matchesSong } from "../library/find";
import { dropIndex } from "../library/order";
import { type CurrentSong, isPlaying } from "../player/nowPlaying";
import { AddToPlaylist } from "./AddToPlaylist";
import { Cover } from "./Cover";
import { DownloadButton, DownloadItem } from "./DownloadButton";
import { GripIcon, PauseIcon, PlayIcon, RemoveIcon } from "./Icons";
import { LikeButton } from "./LikeButton";

type Props = {
  /** The list's accessible name. */
  label: string;
  rows: readonly SavedTrack[];
  nowPlaying: CurrentSong | null;
  /** Play the whole list from this row. */
  onPlay: (index: number) => void;
  /** A playlist's minus button. Liked songs have none: their heart removes them. */
  onRemove?: (track: Track) => void;
  /** When the order is the user's: rows drag, and each row's grip moves it with the keys. */
  onMove?: (from: number, to: number) => void;
  /** "Find in" text. Rows that don't match hide, and reordering waits until it is cleared. */
  query?: string;
  /** What to say when no row matches the query. */
  noMatch?: string;
  /** The new-playlist screen: no column headings and no Added column. */
  compact?: boolean;
};

type Drag = { from: number; over: number | null; after: boolean };

/** A playlist's songs: number, title, when added, length, and the row's tools. */

/** The press landed on the row itself, not on one of its buttons. */
function onRow(e: MouseEvent<HTMLElement>): boolean {
  // A menu opened from the row is on the page body: React still bubbles its events here.
  const target = e.target;
  return target instanceof Element && e.currentTarget.contains(target) && !target.closest("button");
}

const touch = () => matchMedia("(pointer: coarse)").matches;
export function SongTable(props: Props) {
  const { label, rows, nowPlaying, onPlay, onRemove, onMove, compact = false } = props;
  const query = props.query?.trim() ?? "";
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announcement, setAnnouncement] = useState("");
  /** The song whose grip gets focus back once a keyboard move has re-rendered the rows. */
  const [focusId, setFocusId] = useState<TrackId | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const keysHint = useId();
  const now = Date.now();
  const movable = onMove !== undefined && query === "";
  const shown = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => query === "" || matchesSong(row.track, query));

  useEffect(() => {
    if (!focusId) return;
    const grip = list.current?.querySelector<HTMLElement>(`[data-grip="${focusId}"]`);
    if (grip && document.activeElement !== grip) grip.focus();
    setFocusId(null);
  }, [focusId]);

  const move = (from: number, to: number) => {
    const track = rows[from]?.track;
    if (!onMove || !track || to === from || to < 0 || to >= rows.length) return;
    onMove(from, to);
    setAnnouncement(`Moved "${track.title}" to position ${to + 1} of ${rows.length}`);
  };

  const onGripKey = (e: KeyboardEvent<HTMLButtonElement>, index: number, id: TrackId) => {
    const to = {
      ArrowUp: index - 1,
      ArrowDown: index + 1,
      Home: 0,
      End: rows.length - 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    move(index, to);
    setFocusId(id);
  };

  const onDragOver = (e: DragEvent<HTMLLIElement>, index: number) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const box = e.currentTarget.getBoundingClientRect();
    const after = e.clientY > box.top + box.height / 2;
    if (drag.over !== index || drag.after !== after) setDrag({ ...drag, over: index, after });
  };

  const onDrop = (e: DragEvent<HTMLLIElement>) => {
    e.preventDefault();
    if (drag && drag.over !== null) move(drag.from, dropIndex(drag.from, drag.over, drag.after));
    setDrag(null);
  };

  /** Where the pink line shows while dragging. None where the drop would change nothing. */
  const dropLine = (index: number) => {
    if (!drag || drag.over !== index || dropIndex(drag.from, index, drag.after) === drag.from)
      return "";
    return drag.after ? " drop-after" : " drop-before";
  };

  return (
    <section className={`songs${compact ? " songs-compact" : ""}`} aria-label={label}>
      {!compact && (
        <div className="song-grid song-head" aria-hidden="true">
          <span className="song-num">#</span>
          <span>Title</span>
          <span className="song-added">Added</span>
          <span className="song-time">Time</span>
          <span />
        </div>
      )}
      <ol ref={list} className="song-list">
        {shown.map(({ row, index }) => {
          const { track } = row;
          const active = nowPlaying?.id === track.id;
          const playing = isPlaying(nowPlaying, track.id);
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: a tap on the row is a touch shortcut for its Play button, which keys reach
            <li
              key={track.id}
              className={`song-grid song-row${drag?.from === index ? " dragging" : ""}${dropLine(index)}`}
              draggable={movable}
              onDragStart={(e) => {
                if (!movable) return;
                setDrag({ from: index, over: null, after: false });
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", `${track.title} - ${artistNames(track)}`);
              }}
              onDragOver={(e) => onDragOver(e, index)}
              onDrop={onDrop}
              onDragEnd={() => setDrag(null)}
              onDoubleClick={(e) => {
                if (onRow(e)) onPlay(index);
              }}
              // A touch screen has no double tap to spare: one tap plays.
              onClick={(e) => {
                if (onRow(e) && touch()) onPlay(index);
              }}
            >
              <span className="song-num">
                <span className={`num${active ? " active" : ""}`}>{index + 1}</span>
                {movable && (
                  <button
                    type="button"
                    className="grip"
                    data-grip={track.id}
                    aria-label={`Move ${track.title}, position ${index + 1} of ${rows.length}`}
                    aria-describedby={keysHint}
                    onKeyDown={(e) => onGripKey(e, index, track.id)}
                  >
                    <GripIcon />
                  </button>
                )}
              </span>
              <span className="song-title">
                <Cover src={track.artworkUrl} seed={track.id} size={40} radius={4} />
                <span className="track-text">
                  <span className={`track-title ellipsis${active ? " active" : ""}`}>
                    {track.title}
                  </span>
                  <span className="track-artist ellipsis">{artistNames(track)}</span>
                </span>
              </span>
              {!compact && <span className="song-added">{formatAgo(row.addedAt, now)}</span>}
              <span className="song-time">{formatDuration(track.durationMs)}</span>
              <span className="row-tools">
                <button
                  type="button"
                  className="icon-btn row-btn row-play"
                  aria-label={`${playing ? "Pause" : "Play"} ${track.title}`}
                  onClick={() => onPlay(index)}
                >
                  {playing ? <PauseIcon /> : <PlayIcon />}
                </button>
                <LikeButton track={track} />
                <AddToPlaylist track={track} />
                <DownloadButton track={track} />
                {onRemove && (
                  <button
                    type="button"
                    className="icon-btn row-btn"
                    aria-label={`Remove ${track.title} from this playlist`}
                    title="Remove from playlist"
                    onClick={() => onRemove(track)}
                  >
                    <RemoveIcon />
                  </button>
                )}
                <AddToPlaylist
                  track={track}
                  more={(close) => (
                    <>
                      <DownloadItem track={track} close={close} />
                      {onRemove && (
                        <button
                          type="button"
                          role="menuitem"
                          className="menu-item menu-pick"
                          onClick={() => {
                            close(false);
                            onRemove(track);
                          }}
                        >
                          <span className="menu-thumb">
                            <RemoveIcon />
                          </span>
                          Remove from this playlist
                        </button>
                      )}
                    </>
                  )}
                />
              </span>
            </li>
          );
        })}
      </ol>
      {query !== "" && shown.length === 0 && (
        <div className="status">
          <p className="status-title">{props.noMatch ?? `No songs match "${query}"`}</p>
          <p className="muted">Search all music to add it instead.</p>
        </div>
      )}
      {!compact && shown.length > 0 && (
        <p className="hint song-hint">
          {movable
            ? "Drag a row to reorder. Double-click a row to play it."
            : "Double-click a row to play it."}
        </p>
      )}
      <span id={keysHint} className="sr-only">
        Up and Down arrows move the song. Home and End move it to the top or the bottom.
      </span>
      <span className="sr-only" role="status">
        {announcement}
      </span>
    </section>
  );
}
