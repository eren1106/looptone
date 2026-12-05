import { current, type Track } from "@looptone/core";
import { Cover } from "../components/Cover";
import { NextIcon, PauseIcon, PlayIcon, PreviousIcon } from "../components/Icons";
import { SeekBar } from "../components/SeekBar";
import { artistNames } from "../format";
import { useAudioState } from "../player/useAudioState";
import type { Player } from "../player/usePlayer";
import "./mini.css";

/** What the mini player shows. In the desktop app's mini window it arrives from the main window. */
export type MiniState = {
  track: Track | null;
  playing: boolean;
  positionMs: number;
  /** 0 when the length is not known yet. */
  durationMs: number;
};

/** What the mini player's buttons ask of the player. */
export type MiniCommand =
  | { type: "toggle" }
  | { type: "next" }
  | { type: "previous" }
  | { type: "seek"; positionMs: number };

export const NOTHING_PLAYING: MiniState = {
  track: null,
  playing: false,
  positionMs: 0,
  durationMs: 0,
};

/** The mini player's state from the player in this window. Re-renders as the song plays. */
export function useMiniState(player: Player): MiniState {
  const track = current(player.state.queue);
  const now = useAudioState(player.audio);
  return {
    track,
    playing: !now.paused,
    positionMs: now.currentMs,
    durationMs: now.durationMs || track?.durationMs || 0,
  };
}

/** Do what a mini player asked, on the player in this window. */
export function obey(player: Player, command: MiniCommand): void {
  switch (command.type) {
    case "toggle":
      player.togglePlay();
      break;
    case "next":
      player.dispatch({ type: "next" });
      break;
    case "previous":
      player.previous();
      break;
    case "seek":
      player.audio.currentTime = command.positionMs / 1000;
  }
}

type Props = { state: MiniState; send: (command: MiniCommand) => void };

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
        active={track !== null}
        positionMs={state.positionMs}
        durationMs={state.durationMs}
        onSeek={(positionMs) => send({ type: "seek", positionMs })}
      />
    </div>
  );
}
