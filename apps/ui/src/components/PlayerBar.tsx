import { current, type Repeat } from "@looptone/core";
import { type CSSProperties, useState } from "react";
import { artistNames, formatDuration, formatTime } from "../format";
import { useAudioState } from "../player/useAudioState";
import type { Player } from "../player/usePlayer";
import { AddToPlaylist } from "./AddToPlaylist";
import { Cover } from "./Cover";
import { DownloadButton } from "./DownloadButton";
import {
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  QueueIcon,
  RepeatIcon,
  ShuffleIcon,
  VolumeIcon,
} from "./Icons";
import { LikeButton } from "./LikeButton";

const NEXT_REPEAT: Record<Repeat, Repeat> = { off: "all", all: "one", one: "off" };
const REPEAT_LABEL: Record<Repeat, string> = {
  off: "Repeat: off",
  all: "Repeat: all songs",
  one: "Repeat: this song",
};

type Props = {
  player: Player;
  queueOpen: boolean;
  onToggleQueue: () => void;
  /** Now Playing, with the lyrics, is open. */
  lyricsOpen: boolean;
  onToggleLyrics: () => void;
};

const LyricsIcon = () => (
  <svg className="ic" viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
    <path d="M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);

export function PlayerBar({ player, queueOpen, onToggleQueue, lyricsOpen, onToggleLyrics }: Props) {
  const { state, dispatch, audio, togglePlay, previous } = player;
  const track = current(state.queue);
  const now = useAudioState(audio);
  const durationMs = now.durationMs || track?.durationMs || 0;
  /** Where the user is dragging the progress bar. The seek happens on release. */
  const [dragMs, setDragMs] = useState<number | null>(null);
  const shownMs = dragMs ?? now.currentMs;
  const seek = () => {
    if (dragMs === null) return;
    audio.currentTime = dragMs / 1000;
    setDragMs(null);
  };
  const { shuffle, repeat } = state.queue;
  const volume = now.muted ? 0 : now.volume;
  const fill = (part: number): CSSProperties =>
    ({ "--fill": `${Math.min(100, part * 100)}%` }) as CSSProperties;

  return (
    <footer className="player">
      <div className="player-track">
        {track && (
          <>
            <Cover src={track.artworkUrl} seed={track.id} size={56} />
            <span className="track-text">
              <span className="track-title ellipsis">{track.title}</span>
              <span className="track-artist ellipsis">{artistNames(track)}</span>
            </span>
            <span className="player-tools">
              <LikeButton track={track} />
              <AddToPlaylist track={track} />
              <DownloadButton track={track} />
            </span>
          </>
        )}
      </div>

      <div className="player-center">
        <div className="controls">
          <button
            type="button"
            className="icon-btn"
            aria-label="Shuffle"
            aria-pressed={shuffle}
            onClick={() => dispatch({ type: "shuffle", on: !shuffle })}
          >
            <ShuffleIcon />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Previous"
            disabled={!track}
            onClick={previous}
          >
            <PreviousIcon />
          </button>
          <button
            type="button"
            className="play-btn"
            aria-label={now.paused ? "Play" : "Pause"}
            aria-busy={now.loading}
            disabled={!track}
            onClick={togglePlay}
          >
            {now.paused ? <PlayIcon /> : <PauseIcon />}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Next"
            disabled={!track}
            onClick={() => dispatch({ type: "next" })}
          >
            <NextIcon />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={REPEAT_LABEL[repeat]}
            aria-pressed={repeat !== "off"}
            title={REPEAT_LABEL[repeat]}
            onClick={() => dispatch({ type: "repeat", repeat: NEXT_REPEAT[repeat] })}
          >
            <RepeatIcon />
            {repeat === "one" && <span className="badge">1</span>}
          </button>
        </div>
        <div className="progress">
          <span className="time time-now">{track ? formatTime(shownMs) : ""}</span>
          <input
            type="range"
            className="slider"
            aria-label="Song position"
            aria-valuetext={`${formatTime(shownMs)} of ${formatDuration(durationMs) || "unknown"}`}
            min={0}
            max={durationMs || 1}
            step={1000}
            value={Math.min(shownMs, durationMs)}
            disabled={!track || !durationMs}
            style={fill(durationMs ? shownMs / durationMs : 0)}
            onChange={(e) => setDragMs(Number(e.target.value))}
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerUp={seek}
            onKeyUp={seek}
            onBlur={seek}
          />
          <span className="time">{track ? formatDuration(durationMs) : ""}</span>
        </div>
      </div>

      <div className="player-side">
        <button
          type="button"
          className="icon-btn"
          aria-label="Lyrics"
          aria-pressed={lyricsOpen}
          title={lyricsOpen ? "Close lyrics" : "Lyrics"}
          disabled={!track}
          onClick={onToggleLyrics}
        >
          <LyricsIcon />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Queue"
          aria-pressed={queueOpen}
          onClick={onToggleQueue}
        >
          <QueueIcon />
        </button>
        <div className="volume">
          <button
            type="button"
            className="icon-btn"
            aria-label={now.muted ? "Unmute" : "Mute"}
            onClick={() => {
              audio.muted = !audio.muted;
            }}
          >
            <VolumeIcon muted={volume === 0} />
          </button>
          <input
            type="range"
            className="slider"
            aria-label="Volume"
            min={0}
            max={100}
            value={Math.round(volume * 100)}
            style={fill(volume)}
            onChange={(e) => {
              audio.volume = Number(e.target.value) / 100;
              audio.muted = false;
            }}
          />
        </div>
      </div>
    </footer>
  );
}
