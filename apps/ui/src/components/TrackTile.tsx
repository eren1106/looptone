import type { Track } from "@looptone/core";
import { artistNames } from "../format";
import { guessOnRest } from "../player/guess";
import { type CurrentSong, isPlaying } from "../player/nowPlaying";
import { Cover } from "./Cover";
import { PauseIcon, PlayIcon } from "./Icons";
import "./suggestions.css";

type Props = {
  track: Track;
  nowPlaying: CurrentSong | null;
  onPlay: () => void;
  /** Why the song is suggested. */
  why?: string;
};

/** A wide song tile. Hover or focus shows the pink play button; the song playing keeps its pause. */
export function TrackTile({ track, nowPlaying, onPlay, why }: Props) {
  const active = nowPlaying?.id === track.id;
  const playing = isPlaying(nowPlaying, track.id);
  return (
    <button
      type="button"
      className="tile"
      data-playing={playing || undefined}
      aria-label={`${playing ? "Pause" : "Play"} ${track.title} by ${artistNames(track)}`}
      onClick={onPlay}
      {...guessOnRest(track)}
    >
      <Cover src={track.artworkUrl} seed={track.id} size={64} radius={0} />
      <span className="track-text grow">
        <span className={`tile-title ellipsis${active ? " active" : ""}`}>{track.title}</span>
        <span className="track-artist ellipsis">{artistNames(track)}</span>
        {why && <span className="why ellipsis">{why}</span>}
      </span>
      <span className="tile-play" aria-hidden="true">
        {playing ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
      </span>
    </button>
  );
}
