import type { Track } from "@looptone/core";
import { artistNames, formatDuration } from "../format";
import { guessOnRest } from "../player/guess";
import { type CurrentSong, isPlaying } from "../player/nowPlaying";
import { AddToPlaylist } from "./AddToPlaylist";
import { Cover } from "./Cover";
import { DownloadButton, DownloadItem } from "./DownloadButton";
import { NotForMeIcon } from "./Icons";
import { LikeButton } from "./LikeButton";
import "./suggestions.css";

type Props = {
  tracks: readonly Track[];
  nowPlaying: CurrentSong | null;
  onPlay: (index: number) => void;
  /** Album pages number the rows instead of showing covers, and always show a row's "⋯". */
  numbered?: boolean;
  /** Ranked lists number the rows and keep the covers. */
  ranked?: boolean;
  /** Search marks the first row as the song Enter plays. */
  highlightFirst?: boolean;
  /** Suggested songs: why each one is there, by row. */
  why?: readonly string[];
  /** Suggested songs get a "Not for me" button. */
  onNotForMe?: (index: number) => void;
};

export function TrackList(props: Props) {
  const { tracks, nowPlaying, onPlay, numbered, ranked, highlightFirst, why, onNotForMe } = props;
  return (
    <ol className={`track-list${numbered ? " numbered" : ""}`}>
      {tracks.map((track, i) => {
        const active = nowPlaying?.id === track.id;
        const playing = isPlaying(nowPlaying, track.id);
        return (
          <li
            key={track.id}
            className={`track-item${highlightFirst && i === 0 ? " target" : ""}`}
            {...guessOnRest(track)}
          >
            <button
              type="button"
              className="track-row"
              aria-current={active || undefined}
              aria-label={`${playing ? "Pause" : "Play"} ${track.title} by ${artistNames(track)}`}
              onClick={() => onPlay(i)}
            >
              {(numbered || ranked) && <span className="track-number">{i + 1}</span>}
              {!numbered && <Cover src={track.artworkUrl} seed={track.id} size={44} />}
              <span className="track-text grow">
                <span className={`track-title ellipsis${active ? " active" : ""}`}>
                  {track.title}
                </span>
                <span className="track-artist ellipsis">{artistNames(track)}</span>
                {why?.[i] && <span className="why ellipsis">{why[i]}</span>}
              </span>
              <span className="track-duration">{formatDuration(track.durationMs)}</span>
            </button>
            <span className="row-tools">
              <LikeButton track={track} />
              <AddToPlaylist track={track} />
              <DownloadButton track={track} />
              {onNotForMe && (
                <button
                  type="button"
                  className="icon-btn row-btn"
                  aria-label={`Not for me: ${track.title}`}
                  title="Not for me"
                  onClick={() => onNotForMe(i)}
                >
                  <NotForMeIcon />
                </button>
              )}
              <AddToPlaylist
                track={track}
                more={(close) => (
                  <>
                    <DownloadItem track={track} close={close} />
                    {onNotForMe && (
                      <button
                        type="button"
                        role="menuitem"
                        className="menu-item menu-pick"
                        onClick={() => {
                          close(false);
                          onNotForMe(i);
                        }}
                      >
                        <span className="menu-thumb">
                          <NotForMeIcon />
                        </span>
                        Not for me
                      </button>
                    )}
                  </>
                )}
              />
            </span>
          </li>
        );
      })}
    </ol>
  );
}
