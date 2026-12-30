import type { Track } from "@looptone/core";
import { artistNames } from "../format";
import { carry } from "../player/carry";
import { guessOnRest } from "../player/guess";
import { type CurrentSong, isPlaying } from "../player/nowPlaying";
import { AddToPlaylist } from "./AddToPlaylist";
import { Cover } from "./Cover";
import { DownloadItem } from "./DownloadButton";
import { PauseIcon, PlayIcon } from "./Icons";
import { onRow } from "./SongTable";

type Props = {
  track: Track;
  nowPlaying: CurrentSong | null;
  onPlay: () => void;
};

/** A wide song tile. Hover or focus shows the pink play button; the song playing keeps its pause. */
export function TrackTile({ track, nowPlaying, onPlay }: Props) {
  const active = nowPlaying?.id === track.id;
  const playing = isPlaying(nowPlaying, track.id);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the tile is a shortcut for its cover's button, which keys reach
    // biome-ignore lint/a11y/noStaticElementInteractions: see above
    <div
      className="tile"
      data-playing={playing || undefined}
      {...carry([track], track.title)}
      {...guessOnRest(track)}
      onClick={(e) => {
        if (onRow(e)) onPlay();
      }}
    >
      <button
        type="button"
        aria-label={`${playing ? "Pause" : "Play"} ${track.title} by ${artistNames(track)}`}
        onClick={onPlay}
      >
        <Cover src={track.artworkUrl} seed={track.id} size={64} radius={0} />
      </button>
      <span className="track-text grow">
        <span className={`tile-title ellipsis${active ? " active" : ""}`}>{track.title}</span>
        <span className="track-artist ellipsis">{artistNames(track)}</span>
      </span>
      <span className="tile-play" aria-hidden="true">
        {playing ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
      </span>
      <AddToPlaylist track={track} more={(close) => <DownloadItem track={track} close={close} />} />
    </div>
  );
}
