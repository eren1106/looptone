import { current } from "@looptone/core";
import { getLastPlay } from "../api";
import { artistNames, formatDuration, formatTime } from "../format";
import { useAudioState } from "../player/useAudioState";
import type { Player } from "../player/usePlayer";
import { useLoad } from "../useLoad";
import { Cover } from "./Cover";
import { PlayButton } from "./PlayButton";

/** Closer to the end than this, resuming starts the song over instead. */
const NEAR_END_MS = 5000;

/**
 * The song playing now, or else the last song played, at the point it stopped. The server keeps
 * that point, so it survives a restart. Shows nothing on a fresh install.
 */
export function ResumeCard({ player }: { player: Player }) {
  const { state, dispatch, audio, togglePlay } = player;
  const live = current(state.queue);
  const now = useAudioState(audio);
  const [last] = useLoad("last-play", getLastPlay);
  const saved = last.status === "ready" ? last.data : null;
  const track = live ?? saved?.track;
  if (!track) return null;

  const durationMs = (live && now.durationMs) || track.durationMs;
  const positionMs = live ? now.currentMs : (saved?.positionMs ?? 0);
  const playing = live !== null && !now.paused;
  const resume = () => {
    if (live) return togglePlay();
    const fromMs = durationMs && positionMs > durationMs - NEAR_END_MS ? 0 : positionMs;
    dispatch({ type: "playNow", tracks: [track], start: 0, fromMs });
  };

  return (
    <div className="resume">
      <Cover src={track.artworkUrl} seed={track.videoId} size={88} radius={8} />
      <div className="resume-text">
        <span className="resume-label">
          {playing ? "Now playing" : "Pick up where you left off"}
        </span>
        <span className="resume-title ellipsis">{track.title}</span>
        <span className="muted ellipsis">{artistNames(track)}</span>
        <div className="resume-progress">
          {durationMs > 0 && (
            <span className="mini-bar" aria-hidden="true">
              <span style={{ width: `${Math.min(100, (positionMs / durationMs) * 100)}%` }} />
            </span>
          )}
          <span className="time-inline">
            {formatTime(positionMs)}
            {durationMs > 0 && ` / ${formatDuration(durationMs)}`}
          </span>
        </div>
      </div>
      <PlayButton
        label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
        playing={playing}
        onClick={resume}
      />
    </div>
  );
}
