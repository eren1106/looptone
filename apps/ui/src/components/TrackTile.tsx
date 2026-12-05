import type { Track } from "@looptone/core";
import { artistNames } from "../format";
import { Cover } from "./Cover";
import { PlayIcon } from "./Icons";

type Props = { track: Track; active: boolean; onPlay: () => void; variant: "welcome" | "home" };

/** A wide song tile. Hover or focus shows the pink play button. */
export function TrackTile({ track, active, onPlay, variant }: Props) {
  return (
    <button
      type="button"
      className={`tile tile-${variant}`}
      aria-label={`Play ${track.title} by ${artistNames(track)}`}
      onClick={onPlay}
    >
      <Cover
        src={track.artworkUrl}
        seed={track.videoId}
        size={variant === "home" ? 64 : 60}
        radius={0}
      />
      <span className="track-text grow">
        <span className={`tile-title ellipsis${active ? " active" : ""}`}>{track.title}</span>
        <span className="track-artist ellipsis">{artistNames(track)}</span>
      </span>
      <span className="tile-play" aria-hidden="true">
        <PlayIcon size={16} />
      </span>
    </button>
  );
}
