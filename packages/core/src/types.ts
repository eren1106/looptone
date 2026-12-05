export type VideoId = string & { readonly brand: "VideoId" };

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Parse untrusted input into a VideoId. Returns null when the shape is wrong. */
export function parseVideoId(value: string): VideoId | null {
  return VIDEO_ID.test(value) ? (value as VideoId) : null;
}

export type TrackKind =
  | "official-audio"
  | "official-lyric-video"
  | "fan-lyric-video"
  | "music-video"
  | "live";

export type Track = {
  videoId: VideoId;
  title: string;
  artists: { id: string; name: string }[];
  album?: { id: string; name: string };
  durationMs: number;
  artworkUrl: string;
  kind: TrackKind;
};

export type StreamUrl = { videoId: VideoId; url: string; expiresAt: number };

export type Playlist = {
  id: string;
  name: string;
  trackIds: VideoId[];
  importedFrom?: { youtubePlaylistId: string; importedAt: number };
};

export type Play = { videoId: VideoId; playedAt: number; msListened: number };

export type Feedback = { videoId: VideoId; kind: "like" | "dislike" | "hide"; at: number };
