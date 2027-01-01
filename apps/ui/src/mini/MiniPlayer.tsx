import type { Playback, PlayerCommand } from "@looptone/core";
import { Cover } from "../components/Cover";
import { NextIcon, PauseIcon, PlayIcon, PreviousIcon } from "../components/Icons";
import { SeekBar } from "../components/SeekBar";
import { artistNames } from "../format";
import "./mini.css";

type Props = { state: Playback; send: (command: PlayerCommand) => void };

/** The small player: cover, song, the three buttons and the progress bar. */
export function MiniPlayer({ state, send }: Props) {
  const { track, playing } = state;
  return (
    <div className="mini">
      {track ? (
        <Cover src={track.artworkUrl} seed={track.id} size={56} />
      ) : (
        <span className="cover mini-cover-empty" />
      )}
      <span className="track-text">
        <span className="track-title ellipsis">{track ? track.title : "Nothing playing"}</span>
        {track && <span className="track-artist ellipsis">{artistNames(track)}</span>}
      </span>
      <div className="controls">
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous"
          disabled={!track}
          onClick={() => send({ type: "previous" })}
        >
          <PreviousIcon />
        </button>
        <button
          type="button"
          className="play-btn"
          aria-label={playing ? "Pause" : "Play"}
          disabled={!track}
          onClick={() => send({ type: "toggle" })}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Next"
          disabled={!track}
          onClick={() => send({ type: "next" })}
        >
          <NextIcon />
        </button>
      </div>
      <SeekBar
        song={track?.id ?? null}
        positionMs={state.positionMs}
        durationMs={state.durationMs}
        onSeek={(positionMs) => send({ type: "seek", positionMs })}
      />
    </div>
  );
}
