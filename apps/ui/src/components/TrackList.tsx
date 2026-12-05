import type { Track, VideoId } from "@looptone/core";
import { artistNames, formatDuration } from "../format";
import { AddToPlaylist } from "./AddToPlaylist";
import { Cover } from "./Cover";
import { LikeButton } from "./LikeButton";

type Props = {
  tracks: readonly Track[];
  nowPlaying: VideoId | null;
  onPlay: (index: number) => void;
  /** Album pages number the rows instead of showing covers. */
  numbered?: boolean;
  /** Search marks the first row as the song Enter plays. */
  highlightFirst?: boolean;
};

export function TrackList({ tracks, nowPlaying, onPlay, numbered, highlightFirst }: Props) {
  return (
    <ol className="track-list">
      {tracks.map((track, i) => {
        const active = track.videoId === nowPlaying;
        return (
          <li
            key={track.videoId}
            className={`track-item${highlightFirst && i === 0 ? " target" : ""}`}
          >
            <button
              type="button"
              className="track-row"
              aria-current={active || undefined}
              aria-label={`Play ${track.title} by ${artistNames(track)}`}
              onClick={() => onPlay(i)}
            >
              {numbered ? (
                <span className="track-number">{i + 1}</span>
              ) : (
                <Cover src={track.artworkUrl} seed={track.videoId} size={44} />
              )}
              <span className="track-text grow">
                <span className={`track-title ellipsis${active ? " active" : ""}`}>
                  {track.title}
                </span>
                <span className="track-artist ellipsis">{artistNames(track)}</span>
              </span>
              <span className="track-duration">{formatDuration(track.durationMs)}</span>
            </button>
            <span className="row-tools">
              <LikeButton track={track} />
              <AddToPlaylist track={track} />
            </span>
          </li>
        );
      })}
    </ol>
  );
}
