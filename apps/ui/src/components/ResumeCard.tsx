import { current } from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { artistNames, formatDuration, formatTime } from "../format";
import { useGuess } from "../player/guess";
import { useAudioState } from "../player/useAudioState";
import type { Player } from "../player/usePlayer";
import { queries } from "../queries";
import { loadResume } from "../storage";
import { Cover } from "./Cover";
import { PlayButton } from "./PlayButton";

/** Closer to the end than this, resuming starts the song over instead. */
const NEAR_END_MS = 5000;

/**
 * The song playing now, or else the last song played, at the point it stopped. This device keeps
 * that point every few seconds; the server has it as of the last report, which another device
 * (the desktop app or a browser) may have sent later. The newer listen wins. Shows nothing on a
 * fresh install.
 */
export function ResumeCard({ player }: { player: Player }) {
  const { state, dispatch, audio, togglePlay } = player;
  const live = current(state.queue);
  const now = useAudioState(audio);
  const server = useQuery(queries.lastPlay()).data ?? null;
  const local = loadResume();
  const saved = local && (!server || local.playedAt >= server.playedAt) ? local : server;
  const track = live ?? saved?.track;
  useGuess(live ? null : track);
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
    <div className="resume-box">
      <div className="resume">
        <span className="resume-cover">
          <Cover src={track.artworkUrl} seed={track.id} radius={8} />
        </span>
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
    </div>
  );
}
