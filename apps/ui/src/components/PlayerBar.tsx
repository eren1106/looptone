import { current, type Repeat } from "@looptone/core";
import { artistNames } from "../format";
import type { MiniPlayerControl } from "../mini/useMiniPlayer";
import { setSound, useSound } from "../player/soundStore";
import { useAudioState } from "../player/useAudioState";
import type { Player } from "../player/usePlayer";
import { AddToPlaylist } from "./AddToPlaylist";
import { Cover } from "./Cover";
import { DownloadButton, DownloadItem } from "./DownloadButton";
import {
  ChevronDownIcon,
  KaraokeIcon,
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
import { SeekBar, sliderFill } from "./SeekBar";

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
  /** Null where no mini player can open. */
  mini: MiniPlayerControl | null;
};

/** A speech bubble with lines of words: a microphone would read as karaoke. */
const LyricsIcon = () => (
  <svg className="ic" viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
    <path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />
    <path d="M7.5 9h9M7.5 12.5h5" />
  </svg>
);

const MiniPlayerIcon = () => (
  <svg className="ic" viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <rect x="12" y="12" width="6" height="4" rx="1" />
  </svg>
);

export function PlayerBar({
  player,
  queueOpen,
  onToggleQueue,
  lyricsOpen,
  onToggleLyrics,
  mini,
}: Props) {
  const { state, dispatch, audio, togglePlay, previous } = player;
  const track = current(state.queue);
  const now = useAudioState(audio);
  const { shuffle, repeat } = state.queue;
  const volume = now.muted ? 0 : now.volume;
  const { karaoke } = useSound();

  return (
    <footer className="player">
      <div className="player-track">
        {track && (
          <>
            <button
              type="button"
              className="player-song"
              data-open={lyricsOpen || undefined}
              title={lyricsOpen ? "Close Now Playing" : "Open Now Playing"}
              onClick={onToggleLyrics}
            >
              <span className="sr-only">{lyricsOpen ? "Close" : "Open"} Now Playing: </span>
              <span className="player-cover">
                <Cover src={track.artworkUrl} seed={track.id} size={56} />
                <span className="player-expand">
                  <ChevronDownIcon size={24} />
                </span>
              </span>
              <span className="track-text">
                <span className="track-title ellipsis">{track.title}</span>
                <span className="track-artist ellipsis">{artistNames(track)}</span>
              </span>
            </button>
            <span className="player-tools">
              <LikeButton track={track} />
              <AddToPlaylist track={track} />
              <DownloadButton track={track} />
              <AddToPlaylist
                track={track}
                more={(close) => <DownloadItem track={track} close={close} />}
              />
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
        <SeekBar
          active={track !== null}
          positionMs={now.currentMs}
          durationMs={now.durationMs || track?.durationMs || 0}
          onSeek={(ms) => {
            audio.currentTime = ms / 1000;
          }}
        />
      </div>

      <div className="player-side">
        {mini && (
          <button
            type="button"
            className="icon-btn"
            aria-label="Mini player"
            aria-pressed={mini.open}
            title={mini.open ? "Close the mini player" : "Mini player"}
            onClick={mini.toggle}
          >
            <MiniPlayerIcon />
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label="Karaoke"
          aria-pressed={karaoke}
          title={karaoke ? "Karaoke: on, the singer's voice is turned down" : "Karaoke"}
          onClick={() => setSound({ karaoke: !karaoke })}
        >
          <KaraokeIcon />
        </button>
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
            style={sliderFill(volume)}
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
