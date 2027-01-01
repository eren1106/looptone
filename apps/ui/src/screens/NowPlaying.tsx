import {
  current,
  lengthMatches,
  otherUploads,
  swapQuery,
  type Track,
  type TrackKind,
  versionWords,
  videoIdOf,
} from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useLayer } from "../back";
import { Cover } from "../components/Cover";
import { DownloadButton } from "../components/DownloadButton";
import { CheckIcon, ChevronDownIcon } from "../components/Icons";
import { KaraokeButton } from "../components/Karaoke";
import { LikeButton } from "../components/LikeButton";
import { MenuShade } from "../components/MenuShade";
import { artistNames, formatDuration } from "../format";
import { onAndroid } from "../platform";
import { useAudioState } from "../player/useAudioState";
import type { Player } from "../player/usePlayer";
import { queries } from "../queries";
import { LyricsPanel, LyricsStrip } from "./LyricsPanel";
import { SongVideo } from "./SongVideo";
import { useSheetDrag } from "./sheet";
import "./nowPlaying.css";

type Props = { player: Player; onClose: () => void };

/** The full-window view of the song that plays: big cover, its upload, and its lyrics. */
export function NowPlaying({ player, onClose }: Props) {
  const track = current(player.state.queue);
  const now = useAudioState(player.audio);
  const tint = useCoverTint(track?.artworkUrl ?? "");
  /** The video shows in place of the cover, for every song until it is turned off. */
  const [videoOn, setVideoOn] = useState(false);
  /** The song whose video failed to load, and why. Its cover stays. */
  const [videoFailed, setVideoFailed] = useState<{ id: string; text: string } | null>(null);

  /** On a phone, the lyrics fill the screen in place of the song. Wider screens show both. */
  const [lyricsFull, setLyricsFull] = useState(false);
  useLayer(
    "lyrics",
    lyricsFull,
    () => setLyricsFull(false),
    () => setLyricsFull(true),
  );

  const drag = useSheetDrag(onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!track) return null;
  // A local file has no YouTube video, nor other uploads.
  const videoId = videoIdOf(track.id);
  const failed = videoOn && videoFailed?.id === track.id ? videoFailed.text : null;
  const failVideo = () =>
    setVideoFailed({
      id: track.id,
      text: navigator.onLine
        ? "Couldn't load this song's video."
        : "You're offline. The video needs the internet.",
    });
  return (
    <section
      className={lyricsFull ? "np np-lyrics-full" : "np"}
      aria-label="Now playing"
      style={tint ? ({ "--np-tint": tint } as CSSProperties) : undefined}
      // The lyrics scroll under the finger instead.
      {...(lyricsFull ? {} : drag)}
    >
      <button type="button" className="icon-btn np-close" aria-label="Close" onClick={onClose}>
        <ChevronDownIcon size={24} />
      </button>
      {lyricsFull && (
        <button type="button" className="np-back" onClick={() => setLyricsFull(false)}>
          <ChevronDownIcon size={24} />
          <span className="sr-only">Close the lyrics: </span>
          <Cover src={track.artworkUrl} seed={track.id} size={44} />
          <span className="track-text">
            <span className="track-title ellipsis">{track.title}</span>
            <span className="track-artist ellipsis">{artistNames(track)}</span>
          </span>
        </button>
      )}
      <div className="np-body">
        <div className="np-song">
          {videoOn && videoId && !failed ? (
            <SongVideo key={track.id} videoId={videoId} audio={player.audio} onFail={failVideo} />
          ) : (
            <Cover src={track.artworkUrl} seed={track.id} radius={12} />
          )}
          <div className="np-head">
            <div className="np-titles">
              <h1>{track.title}</h1>
              <span>{artistNames(track)}</span>
            </div>
            <span className="np-tools">
              <LikeButton track={track} />
              <DownloadButton track={track} />
              {/* A phone has no player bar: its karaoke button is here. */}
              <KaraokeButton track={track} />
            </span>
          </div>
          {videoId && (
            <div className="np-chips">
              <UploadPicker
                key={track.id}
                track={track}
                onPick={(upload) => playUpload(player, upload)}
              />
              <button
                type="button"
                className="np-chip"
                aria-pressed={videoOn}
                onClick={() => {
                  // Turning it on tries again after a failure.
                  if (!videoOn && navigator.onLine) setVideoFailed(null);
                  else if (!videoOn) failVideo();
                  setVideoOn(!videoOn);
                }}
              >
                <VideoIcon />
                Video
              </button>
            </div>
          )}
          {failed && <p className="np-video-note">{failed}</p>}
          <LyricsStrip
            trackId={track.id}
            positionMs={now.currentMs}
            onOpen={() => setLyricsFull(true)}
          />
        </div>
        <section className="np-lyrics" aria-label="Lyrics">
          <LyricsPanel
            key={track.id}
            trackId={track.id}
            positionMs={now.currentMs}
            onSeek={(ms) => {
              player.audio.currentTime = ms / 1000;
            }}
          />
        </section>
      </div>
    </section>
  );
}

const KIND_NAME: Record<TrackKind, string> = {
  "official-audio": "Official audio",
  "official-lyric-video": "Official lyric video",
  "fan-lyric-video": "Lyric video",
  "music-video": "Music video",
  live: "Live version",
  "local-file": "Local file",
};

/** What the chip calls an upload: "Official audio", or the version it is ("Live version"). */
function uploadName(t: Track): string {
  const version = versionWords(t.title)[0];
  if (!version || t.kind !== "official-audio") return KIND_NAME[t.kind];
  return `${version[0]?.toUpperCase()}${version.slice(1)} version`;
}

/** How an upload compares with the one that plays. */
function uploadNote(t: Track, playing: Track): string {
  const length = formatDuration(t.durationMs);
  if (t === playing) return `Playing now · ${length}`;
  if (lengthMatches(t.durationMs, playing.durationMs)) return `Same length · ${length}`;
  return `${t.durationMs > playing.durationMs ? "Longer" : "Shorter"} · ${length}`;
}

/** The upload chip, and the list of the song's other uploads it opens. */
function UploadPicker({ track, onPick }: { track: Track; onPick: (upload: Track) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  useLayer("menu", open && onAndroid, close);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div className="np-upload" ref={box}>
      <button
        type="button"
        className="np-chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="np-chip-label">Playing</span>
        <span>{uploadName(track)}</span>
        <ChevronDownIcon size={16} />
      </button>
      {open && (
        <>
          <MenuShade onPress={close} />
          <UploadList
            track={track}
            onPick={(upload) => {
              close();
              if (upload !== track) onPick(upload);
            }}
          />
        </>
      )}
    </div>
  );
}

function UploadList({ track, onPick }: { track: Track; onPick: (upload: Track) => void }) {
  const load = useQuery(queries.search(swapQuery(track)));
  const others = load.data ? otherUploads(track, load.data.songs) : [];
  return (
    <div className="np-menu" role="listbox" aria-label="Choose an upload">
      {[track, ...others].map((t) => (
        <button
          key={t.id}
          type="button"
          role="option"
          aria-selected={t === track}
          className="np-option"
          onClick={() => onPick(t)}
        >
          <span className="np-option-text">
            <span className="np-option-name">{uploadName(t)}</span>
            <span className="np-option-note ellipsis">
              {uploadNote(t, track)}
              {t.album && t !== track ? ` · ${t.album.name}` : ""}
            </span>
          </span>
          {t === track && <CheckIcon />}
        </button>
      ))}
      {load.isPending && <p className="np-menu-note">Looking for other uploads…</p>}
      {load.isError && !load.data && (
        <p className="np-menu-note">
          Couldn't search YouTube.{" "}
          <button type="button" className="np-menu-retry" onClick={() => load.refetch()}>
            Try again
          </button>
        </p>
      )}
      {load.data && others.length === 0 && (
        <p className="np-menu-note">No other uploads of this song.</p>
      )}
    </div>
  );
}

/** Play `upload` in place of the song that plays, at the same spot in the queue. */
function playUpload(player: Player, upload: Track): void {
  const playing = current(player.state.queue);
  if (!playing) return;
  // The same recording at another upload picks up where the song is; another version starts over.
  const fromMs = lengthMatches(upload.durationMs, playing.durationMs)
    ? player.audio.currentTime * 1000
    : 0;
  player.dispatch({ type: "replaceCurrent", track: upload, fromMs });
}

/** A dark tint of the cover's main colour, or null until it is known or when it can't be read. */
function useCoverTint(src: string): string | null {
  const [tint, setTint] = useState<{ src: string; color: string } | null>(null);
  useEffect(() => {
    if (!src) return;
    const img = new Image();
    // Reading pixels needs CORS. Artwork served without it leaves the plain background.
    img.crossOrigin = "anonymous";
    img.referrerPolicy = "no-referrer";
    img.onload = () => {
      const color = averageColor(img);
      if (color) setTint({ src, color });
    };
    img.src = src;
    return () => {
      img.onload = null;
    };
  }, [src]);
  return tint?.src === src ? tint.color : null;
}

function averageColor(img: HTMLImageElement): string | null {
  const size = 16;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, size, size);
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, size, size).data;
  } catch {
    return null;
  }
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < data.length; i += 4) {
    r += data[i] ?? 0;
    g += data[i + 1] ?? 0;
    b += data[i + 2] ?? 0;
  }
  const n = data.length / 4;
  const [h, s] = hueAndSaturation(r / n / 255, g / n / 255, b / n / 255);
  return `${Math.round(h)} ${Math.round(Math.min(s, 0.5) * 100)}%`;
}

/** HSL hue in degrees and saturation from 0 to 1. */
function hueAndSaturation(r: number, g: number, b: number): [number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return [0, 0];
  const l = (max + min) / 2;
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s];
}

const VideoIcon = () => (
  <svg className="ic" viewBox="0 0 24 24" width={16} height={16} aria-hidden="true">
    <rect x="3" y="6" width="13" height="12" rx="2" />
    <path d="m16 10 5-3v10l-5-3" />
  </svg>
);
