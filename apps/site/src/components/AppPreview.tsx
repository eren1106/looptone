import type { Track, VideoId } from "@looptone/core";
import { Cover } from "@looptone/ui/components/Cover";
import {
  DownloadIcon,
  FolderIcon,
  HeartIcon,
  HomeIcon,
  KaraokeIcon,
  LibraryIcon,
  Logo,
  NextIcon,
  PauseIcon,
  PreviousIcon,
  QueueIcon,
  RepeatIcon,
  SearchIcon,
  SettingsIcon,
  ShuffleIcon,
  StatsIcon,
  VolumeIcon,
} from "@looptone/ui/components/Icons";
import { PlayButton } from "@looptone/ui/components/PlayButton";
import { TrackTile } from "@looptone/ui/components/TrackTile";

// The hero picture: the app's own components, filled with mock songs and rendered to plain HTML at
// build time. It is a picture, so nothing in it can be clicked or focused.

const song = (n: number, title: string): Track => ({
  id: `mockSong00${n}` as VideoId,
  title,
  artists: [{ id: "mock-artist", name: "Mock Artist" }],
  durationMs: 211_000,
  artworkUrl: "",
  kind: "official-audio",
});

const SONGS = [
  "Mock Song",
  "Mock Song Two",
  "Mock Song Three",
  "Mock Song Four",
  "Mock Song Five",
  "Mock Song Six",
].map((title, i) => song(i, title));
const [playing] = SONGS as [Track];
const nowPlaying = { id: playing.id, paused: false };
const noop = () => {};

const PLAYLISTS = [
  ["Mock Mix", "10 songs"],
  ["Late Night", "8 songs"],
  ["Workout", "10 songs"],
];

const LYRICS = [
  "Streetlights hum a quiet tune",
  "I left the window open wide",
  "Play it once and play it twice",
  "Every chorus brings you back",
  "Hold the note a little longer",
];

function Desktop() {
  return (
    <div className="shot shot-desktop">
      <div className="shot-win">
        <div className="shot-side">
          <Logo />
          <div className="shot-nav on">
            <HomeIcon />
            Home
          </div>
          <div className="shot-nav">
            <LibraryIcon />
            Library
          </div>
          <div className="shot-nav">
            <FolderIcon />
            Local files
          </div>
          <div className="shot-nav">
            <StatsIcon />
            Stats
          </div>
          <div className="shot-nav">
            <SettingsIcon />
            Settings
          </div>
          <hr />
          <div className="shot-list">
            <span className="shot-liked">
              <HeartIcon filled size={18} />
            </span>
            <span>
              <b>Liked songs</b>
              <small>12 songs</small>
            </span>
          </div>
          {PLAYLISTS.map(([name, count]) => (
            <div className="shot-list" key={name}>
              <Cover src="" seed={name ?? ""} size={40} />
              <span>
                <b>{name}</b>
                <small>{count}</small>
              </span>
            </div>
          ))}
        </div>

        <div className="shot-home">
          <div className="shot-search">
            <SearchIcon size={18} />
            What do you want to play?
          </div>
          <h3>Good evening</h3>
          <div className="shot-resume">
            <Cover src="" seed={playing.id} size={72} />
            <span className="grow">
              <small>Pick up where you left off</small>
              <b>{playing.title}</b>
              <span className="muted">Mock Artist</span>
              <span className="shot-progress">
                <i />
              </span>
            </span>
            <PlayButton label="Play" onClick={noop} />
          </div>
          <h4>Jump back in</h4>
          <div className="tile-grid">
            {SONGS.map((track) => (
              <TrackTile
                key={track.id}
                track={track}
                nowPlaying={nowPlaying}
                onPlay={noop}
                variant="home"
              />
            ))}
          </div>
        </div>

        <div className="shot-queue">
          <b>Queue</b>
          <small>Now playing</small>
          {SONGS.map((track, i) => (
            <div className={`shot-list${i === 0 ? " on" : ""}`} key={track.id}>
              <Cover src="" seed={track.id} size={40} />
              <span>
                <b>{track.title}</b>
                <small>Mock Artist</small>
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="shot-transport">
        <div className="shot-list">
          <Cover src="" seed={playing.id} size={44} />
          <span>
            <b>{playing.title}</b>
            <small>Mock Artist</small>
          </span>
          <span className="shot-liked-icon">
            <HeartIcon filled size={18} />
          </span>
        </div>
        <Controls />
        <div className="shot-extra">
          <KaraokeIcon />
          <QueueIcon />
          <VolumeIcon muted={false} />
          <span className="shot-progress">
            <i style={{ width: "70%" }} />
          </span>
        </div>
      </div>
    </div>
  );
}

function Controls() {
  return (
    <div className="shot-controls">
      <div>
        <ShuffleIcon />
        <PreviousIcon />
        <span className="shot-play">
          <PauseIcon size={18} />
        </span>
        <NextIcon />
        <RepeatIcon />
      </div>
      <span className="shot-progress">
        <i />
      </span>
    </div>
  );
}

function Phone() {
  return (
    <div className="shot-phone">
      <div className="shot shot-lyrics">
        <b className="shot-title">{playing.title}</b>
        <span className="muted">Mock Artist</span>
        <div className="shot-icons">
          <span className="shot-liked-icon">
            <HeartIcon filled size={20} />
          </span>
          <DownloadIcon size={20} />
          <KaraokeIcon />
        </div>
        <div className="shot-lines">
          {LYRICS.map((line, i) => (
            <span key={line} className={i === 2 ? "on" : undefined}>
              {line}
            </span>
          ))}
        </div>
        <Controls />
      </div>
    </div>
  );
}

export function AppPreview() {
  return (
    <div className="stage" role="img" aria-label="Looptone on a computer and on a phone">
      <div inert>
        <Desktop />
        <Phone />
      </div>
    </div>
  );
}
