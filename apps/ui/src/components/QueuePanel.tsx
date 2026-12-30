import type { Track } from "@looptone/core";
import {
  type DragEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { artistNames } from "../format";
import { dropIndex } from "../library/order";
import { AddToQueueContext } from "../player/addToQueue";
import { carriedSongs } from "../player/carry";
import { type QueueEntry, queueView } from "../player/player";
import type { Player } from "../player/usePlayer";
import { AddToPlaylist } from "./AddToPlaylist";
import { Cover } from "./Cover";
import { DownloadItem } from "./DownloadButton";
import { useDragScroll } from "./dragScroll";
import { useDrawnRows } from "./drawnRows";
import { CloseIcon, GripIcon, NotForMeIcon, RemoveIcon } from "./Icons";
import { onRow } from "./SongTable";
import "./suggestions.css";

type Props = { player: Player; onClose: () => void };

/** A row of .queue-rows in styles.css, and the space between two. */
const ROW_HEIGHT = 60;
const ROW_SPACE = 4;

/**
 * Places in the play order: they stay the same when the next song starts during the drag. `from` is
 * null for songs that come from elsewhere in the app (carry.ts).
 */
type Drag = { from: number | null; over: number | null; after: boolean };

export function QueuePanel({ player, onClose }: Props) {
  const { state, dispatch } = player;
  const { earlier, now, fromYou, suggested } = queueView(state);
  const autoplay = state.queue.autoplay;
  const rows = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announcement, setAnnouncement] = useState("");
  /** Where a keyboard move put a song: its grip gets focus once the rows are drawn again. */
  const [moved, setMoved] = useState<{ to: number } | null>(null);
  const keysHint = useId();
  const addToQueue = useContext(AddToQueueContext);
  useDragScroll(rows, drag !== null);
  const first = fromYou[0]?.index ?? 0;
  const pieces = useDrawnRows(rows, fromYou.length, ROW_HEIGHT + ROW_SPACE, [
    drag?.from ? drag.from - first : -1,
    moved ? moved.to - first : -1,
  ]);
  const play = (entry: QueueEntry) => () => dispatch({ type: "jumpTo", index: entry.index });
  const remove = (entry: QueueEntry) => () => dispatch({ type: "remove", index: entry.index });

  // The songs above it can push the one playing off the screen: bring it back when it changes.
  const nowRow = useRef<HTMLDivElement>(null);
  const hasEarlier = earlier.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new song is a new place
  useLayoutEffect(() => {
    if (hasEarlier) nowRow.current?.scrollIntoView({ block: "center" });
  }, [now, hasEarlier]);

  useEffect(() => {
    if (moved) rows.current?.querySelector<HTMLElement>(`[data-grip="${moved.to}"]`)?.focus();
  }, [moved]);

  const last = first + fromYou.length - 1;
  const move = (from: number, to: number) => {
    const track = fromYou[from - first]?.track;
    if (!track || to === from || to < first || to > last) return false;
    dispatch({ type: "move", from, to });
    setAnnouncement(`Moved "${track.title}" to position ${to - first + 1} of ${fromYou.length}`);
    return true;
  };

  const onGripKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: first, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (move(index, to)) setMoved({ to });
  };

  /** What makes one of the user's next songs drag, and take a drop. */
  const dragging = ({ track, index }: QueueEntry): HTMLAttributes<HTMLDivElement> => {
    const from = drag?.from ?? null;
    const lands =
      drag?.over === index && (from === null || dropIndex(from, index, drag.after) !== from);
    const line = !lands ? "" : drag.after ? " drop-after" : " drop-before";
    return {
      className: `qrow${from === index ? " dragging" : ""}${line}`,
      draggable: true,
      onDragStart: (e) => {
        setDrag({ from: index, over: null, after: false });
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", `${track.title} - ${artistNames(track)}`);
      },
      onDragOver: (e: DragEvent<HTMLDivElement>) => {
        if (from === null && !carriedSongs()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = from === null ? "copy" : "move";
        const box = e.currentTarget.getBoundingClientRect();
        const after = e.clientY > box.top + box.height / 2;
        if (drag?.over !== index || drag.after !== after) setDrag({ from, over: index, after });
      },
      onDrop: (e) => {
        if (!drag || from === null) return; // The panel takes songs from elsewhere.
        e.preventDefault();
        move(from, dropIndex(from, index, drag.after));
        setDrag(null);
      },
      onDragEnd: () => setDrag(null),
    };
  };

  /** Songs dragged here from elsewhere: over one of the next songs they go there, else last. */
  const receiving: HTMLAttributes<HTMLElement> = {
    onDragOver: (e) => {
      // A row has answered already, or this is one of the queue's own.
      if (e.defaultPrevented || !carriedSongs() || (drag && drag.from !== null)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      // Between two rows the line stays where it is.
      if (drag && rows.current?.contains(e.target as Node)) return;
      if (drag?.over !== null) setDrag({ from: null, over: null, after: false });
    },
    onDragLeave: (e) => {
      const box = e.currentTarget.getBoundingClientRect();
      const inside =
        e.clientX > box.left &&
        e.clientX < box.right &&
        e.clientY > box.top &&
        e.clientY < box.bottom;
      if (drag?.from === null && !inside) setDrag(null);
    },
    onDrop: (e) => {
      const carried = carriedSongs();
      if (!carried || drag?.from !== null) return;
      e.preventDefault();
      const at = drag.over === null ? undefined : drag.over + (drag.after ? 1 : 0);
      addToQueue?.(carried.songs, carried.name, at);
      setDrag(null);
    },
  };

  return (
    <aside
      className={`queue panel scroll${drag?.from === null && drag.over === null ? " drop-last" : ""}`}
      aria-labelledby="queue-heading"
      {...receiving}
    >
      <div className="queue-head">
        <h2 id="queue-heading">Queue</h2>
        {(hasEarlier || fromYou.length > 0) && (
          <button
            type="button"
            className="queue-clear"
            aria-label="Clear queue"
            onClick={() => {
              player.clearQueue();
              // This button goes away with the songs.
              closeButton.current?.focus();
            }}
          >
            Clear
          </button>
        )}
        <button
          ref={closeButton}
          type="button"
          className="icon-btn"
          aria-label="Close queue"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>

      {hasEarlier && (
        <>
          <h3 className="queue-label">Earlier</h3>
          {earlier.map((entry) => (
            <Row key={entry.index} entry={entry} onPlay={play(entry)} onRemove={remove(entry)} />
          ))}
        </>
      )}

      {now ? (
        <>
          <h3 className="queue-label">Now playing</h3>
          <div ref={nowRow} className="qrow" aria-current="true">
            <span className="qrow-main">
              <Cover src={now.artworkUrl} seed={now.id} size={44} />
              <TrackText track={now} active />
            </span>
            <span className="qrow-tools">
              <SongMenu track={now} />
            </span>
          </div>
        </>
      ) : (
        <p className="queue-empty">
          <span>Nothing playing yet</span>
          <span className="muted">Search for a song to start.</span>
        </p>
      )}

      {fromYou.length > 0 && (
        <>
          <h3 className="queue-label">Next from you</h3>
          <div ref={rows} className="queue-rows">
            {pieces.map((piece) => {
              if ("gap" in piece) {
                const height = piece.gap * (ROW_HEIGHT + ROW_SPACE) - ROW_SPACE;
                return <div key={`gap ${piece.before}`} style={{ height }} />;
              }
              const entry = fromYou[piece.row] as QueueEntry;
              return (
                <Row
                  key={entry.index}
                  at={piece.row}
                  entry={entry}
                  onPlay={play(entry)}
                  onRemove={remove(entry)}
                  drag={dragging(entry)}
                  grip={
                    <button
                      type="button"
                      className="grip"
                      data-grip={entry.index}
                      aria-label={`Move ${entry.track.title}, position ${piece.row + 1} of ${fromYou.length}`}
                      aria-describedby={keysHint}
                      onKeyDown={(e) => onGripKey(e, entry.index)}
                    >
                      <GripIcon />
                    </button>
                  }
                >
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove ${entry.track.title} from the queue`}
                    onClick={remove(entry)}
                  >
                    <CloseIcon />
                  </button>
                </Row>
              );
            })}
          </div>
          <span id={keysHint} className="sr-only">
            Up and Down arrows move the song. Home and End move it to the top or the bottom.
          </span>
        </>
      )}
      <span className="sr-only" role="status">
        {announcement}
      </span>

      <button
        type="button"
        className="autoplay-toggle"
        aria-pressed={autoplay}
        onClick={() => dispatch({ type: "autoplay", on: !autoplay })}
      >
        <span className="track-text">
          <span className="queue-label-text">Autoplay</span>
          <span className="hint">Similar songs when your queue ends</span>
        </span>
        <span className="switch" />
      </button>
      {autoplay &&
        suggested.map((entry) => (
          <Row key={entry.index} entry={entry} onPlay={play(entry)} onRemove={remove(entry)}>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Not for me: ${entry.track.title}`}
              title="Not for me"
              onClick={() => player.notForMe(entry)}
            >
              <NotForMeIcon />
            </button>
          </Row>
        ))}
    </aside>
  );
}

type RowProps = {
  entry: QueueEntry;
  /** Its place among the rows that draw as they scroll into view. */
  at?: number;
  onPlay: () => void;
  onRemove: () => void;
  /** For a row that drags, and the grip that moves it with the keys. */
  drag?: HTMLAttributes<HTMLDivElement>;
  grip?: ReactNode;
  children?: ReactNode;
};

function Row({ entry, at, onPlay, onRemove, drag, grip, children }: RowProps) {
  const { track } = entry;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the row is a shortcut for its Play button, which keys reach
    // biome-ignore lint/a11y/noStaticElementInteractions: see above
    <div
      className="qrow"
      data-row={at}
      {...drag}
      onClick={(e) => {
        if (onRow(e)) onPlay();
      }}
    >
      {grip}
      <span className="qrow-main">
        <button
          type="button"
          aria-label={`Play ${track.title} by ${artistNames(track)}`}
          onClick={onPlay}
        >
          <Cover src={track.artworkUrl} seed={track.id} size={44} />
        </button>
        <TrackText track={track} why={entry.why} />
      </span>
      <span className="qrow-tools">
        {children}
        <SongMenu track={track} onRemove={onRemove} />
      </span>
    </div>
  );
}

/** A song's "⋯", as in every other list. The song playing can't be removed. */
function SongMenu({ track, onRemove }: { track: Track; onRemove?: () => void }) {
  return (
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
                onRemove();
              }}
            >
              <span className="menu-thumb">
                <RemoveIcon />
              </span>
              Remove from queue
            </button>
          )}
        </>
      )}
    />
  );
}

type TextProps = { track: Track; active?: boolean; why?: string };

function TrackText({ track, active = false, why = "" }: TextProps) {
  return (
    <span className="track-text">
      <span className={`track-title ellipsis${active ? " active" : ""}`}>{track.title}</span>
      <span className="track-artist ellipsis">{artistNames(track)}</span>
      {why && <span className="why ellipsis">{why}</span>}
    </span>
  );
}
