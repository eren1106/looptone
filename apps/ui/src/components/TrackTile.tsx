import type { Track } from "@looptone/core";
import { artistNames } from "../format";
import { type CurrentSong, isPlaying } from "../player/nowPlaying";
import { Cover } from "./Cover";
import { PauseIcon, PlayIcon } from "./Icons";

type Props = {
  track: Track;
  nowPlaying: CurrentSong | null;
  onPlay: () => void;
  variant: "welcome" | "home";
};

/** A wide song tile. Hover or focus shows the pink play button; the song playing keeps its pause. */
export function TrackTile({ track, nowPlaying, onPlay, variant }: Props) {
  const active = nowPlaying?.id === track.id;
  const playing = isPlaying(nowPlaying, track.id);
  return (
    <button
      type="button"
      className={`tile tile-${variant}`}
      data-playing={playing || undefined}
      aria-label={`${playing ? "Pause" : "Play"} ${track.title} by ${artistNames(track)}`}
      onClick={onPlay}
    >
      <Cover
        src={track.artworkUrl}
        seed={track.id}
        size={variant === "home" ? 64 : 60}
        radius={0}
      />
      <span className="track-text grow">
        <span className={`tile-title ellipsis${active ? " active" : ""}`}>{track.title}</span>
        <span className="track-artist ellipsis">{artistNames(track)}</span>
      </span>
      <span className="tile-play" aria-hidden="true">
        {playing ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
      </span>
    </button>
  );
}
