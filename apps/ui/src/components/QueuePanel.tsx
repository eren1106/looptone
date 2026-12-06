import type { Track } from "@looptone/core";
import type { ReactNode } from "react";
import { artistNames } from "../format";
import { type QueueEntry, queueView } from "../player/player";
import type { Player } from "../player/usePlayer";
import { Cover } from "./Cover";
import { CloseIcon, NotForMeIcon } from "./Icons";
import "./suggestions.css";

type Props = { player: Player; onClose: () => void };

export function QueuePanel({ player, onClose }: Props) {
  const { state, dispatch } = player;
  const { now, fromYou, suggested } = queueView(state);
  const autoplay = state.queue.autoplay;
  const play = (entry: QueueEntry) => () => dispatch({ type: "jumpTo", index: entry.index });

  return (
    <aside className="queue panel scroll" aria-labelledby="queue-heading">
      <div className="queue-head">
        <h2 id="queue-heading">Queue</h2>
        <button type="button" className="icon-btn" aria-label="Close queue" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      {now ? (
        <>
          <h3 className="queue-label">Now playing</h3>
          <div className="qrow" aria-current="true">
            <span className="qrow-main">
              <TrackText track={now} active />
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
          {fromYou.map((entry) => (
            <Row key={entry.index} entry={entry} onPlay={play(entry)}>
              <button
                type="button"
                className="icon-btn row-action"
                aria-label={`Remove ${entry.track.title} from the queue`}
                onClick={() => dispatch({ type: "remove", index: entry.index })}
              >
                <CloseIcon />
              </button>
            </Row>
          ))}
        </>
      )}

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
          <Row key={entry.index} entry={entry} onPlay={play(entry)}>
            <button
              type="button"
              className="icon-btn row-action"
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

function Row({
  entry,
  onPlay,
  children,
}: {
  entry: QueueEntry;
  onPlay: () => void;
  children?: ReactNode;
}) {
  const { track } = entry;
  return (
    <div className="qrow">
      <button
        type="button"
        className="qrow-main"
        aria-label={`Play ${track.title} by ${artistNames(track)}`}
        onClick={onPlay}
      >
        <TrackText track={track} why={entry.by ? `Added by ${entry.by}` : entry.why} />
      </button>
      {children}
    </div>
  );
}

type TextProps = { track: Track; active?: boolean; why?: string };

function TrackText({ track, active = false, why = "" }: TextProps) {
  return (
    <>
      <Cover src={track.artworkUrl} seed={track.id} size={44} />
      <span className="track-text">
        <span className={`track-title ellipsis${active ? " active" : ""}`}>{track.title}</span>
        <span className="track-artist ellipsis">{artistNames(track)}</span>
        {why && <span className="why ellipsis">{why}</span>}
      </span>
    </>
  );
}
