import type { Suggestion } from "./recommend";

export type VideoId = string & { readonly brand: "VideoId" };

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Parse untrusted input into a VideoId. Returns null when the shape is wrong. */
export function parseVideoId(value: string): VideoId | null {
  return VIDEO_ID.test(value) ? (value as VideoId) : null;
}

/** A song file in one of the user's music folders: "local:" and a hash of the file's path. */
export type LocalId = string & { readonly brand: "LocalId" };

export const LOCAL_PREFIX = "local:";
const LOCAL_ID = /^local:[0-9a-f]{16}$/;

/** Parse untrusted input into a LocalId. Returns null when the shape is wrong. */
export function parseLocalId(value: string): LocalId | null {
  return LOCAL_ID.test(value) ? (value as LocalId) : null;
}

/**
 * Which song, from either source: a VideoId plays from YouTube (or from its download), a LocalId
 * from a file on this computer. The two never collide: a video id has no colon.
 */
export type TrackId = VideoId | LocalId;

/** Parse untrusted input into a TrackId. Returns null when it is neither shape. */
export function parseTrackId(value: string): TrackId | null {
  return parseVideoId(value) ?? parseLocalId(value);
}

export const isLocalId = (id: TrackId): id is LocalId => id.startsWith(LOCAL_PREFIX);

/** The YouTube video a song plays from, or null for a local file. */
export const videoIdOf = (id: TrackId): VideoId | null => (isLocalId(id) ? null : id);

/** The upload a YouTube song comes from (see the source ladder), or "local-file" for a local song. */
const TRACK_KINDS = [
  "official-audio",
  "official-lyric-video",
  "fan-lyric-video",
  "music-video",
  "live",
  "local-file",
] as const;

export type TrackKind = (typeof TRACK_KINDS)[number];

export type Track = {
  id: TrackId;
  title: string;
  artists: { id: string; name: string }[];
  album?: { id: string; name: string };
  durationMs: number;
  /** A web URL, a path on the Looptone server (a local file's cover), or "" for none. */
  artworkUrl: string;
  kind: TrackKind;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isNamed = (v: unknown): v is { id: string; name: string } =>
  isRecord(v) && typeof v.id === "string" && typeof v.name === "string";

/** A web URL, or a path on this server. Never "//host" or another scheme such as javascript:. */
const ARTWORK_URL = /^(?:https?:\/\/|\/(?!\/))/;

/** Parse untrusted JSON into a Track. Returns null when any field has the wrong shape. */
export function parseTrack(value: unknown): Track | null {
  if (!isRecord(value)) return null;
  const { title, artists, album, durationMs, artworkUrl, kind } = value;
  const id = typeof value.id === "string" ? parseTrackId(value.id) : null;
  if (!id || typeof title !== "string") return null;
  if (!Array.isArray(artists) || !artists.every(isNamed)) return null;
  if (album !== undefined && !(isNamed(album) && album.id)) return null;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return null;
  if (typeof artworkUrl !== "string" || (artworkUrl && !ARTWORK_URL.test(artworkUrl))) return null;
  if (!TRACK_KINDS.includes(kind as TrackKind)) return null;
  // A local file is "local-file", and only a local file is.
  if (isLocalId(id) !== (kind === "local-file")) return null;
  return {
    id,
    title,
    artists: artists.map((a) => ({ id: a.id, name: a.name })),
    ...(album ? { album: { id: album.id, name: album.name } } : {}),
    durationMs: Math.round(durationMs),
    artworkUrl,
    kind: kind as TrackKind,
  };
}

export type StreamUrl = { videoId: VideoId; url: string; expiresAt: number };

export type Play = { trackId: TrackId; playedAt: number; msListened: number };

/** "import": the song came in with an imported playlist, a weak like for recommendations. */
export type Feedback = {
  trackId: TrackId;
  kind: "like" | "dislike" | "hide" | "import";
  at: number;
};

// HTTP contract between the server and the UI.

export type ArtistSummary = { id: string; name: string; artworkUrl: string };

/** The languages the owner can pick on first launch. Each points Home's charts at a region. */
export const LANGUAGES = [
  "mandarin",
  "cantonese",
  "english",
  "malay",
  "hokkien",
  "korean",
  "japanese",
  "hindi",
  "tamil",
  "other",
] as const;
export type Language = (typeof LANGUAGES)[number];

/** GET and PUT /api/taste: what the owner picked on first launch. GET answers null until then. */
export type TastePicks = { languages: Language[]; artists: ArtistSummary[] };

const MAX_PICKED_ARTISTS = 50;

/** Parse untrusted JSON into picks. Returns null when any field has the wrong shape. */
export function parseTastePicks(value: unknown): TastePicks | null {
  if (!isRecord(value) || !Array.isArray(value.languages) || !Array.isArray(value.artists))
    return null;
  if (!value.languages.every((l) => LANGUAGES.includes(l as Language))) return null;
  if (value.artists.length > MAX_PICKED_ARTISTS) return null;
  const artists: ArtistSummary[] = [];
  for (const a of value.artists as unknown[]) {
    if (!isNamed(a) || !a.id) return null;
    const art = (a as { artworkUrl?: unknown }).artworkUrl;
    if (typeof art !== "string" || (art && !ARTWORK_URL.test(art))) return null;
    if (!artists.some((b) => b.id === a.id))
      artists.push({ id: a.id, name: a.name, artworkUrl: art });
  }
  return { languages: [...new Set(value.languages as Language[])], artists };
}

export type AlbumSummary = {
  id: string;
  title: string;
  /** For example "Single • 2025" or "Album • Mock Artist". */
  subtitle: string;
  artworkUrl: string;
};

export type Artist = ArtistSummary & { topSongs: Track[]; albums: AlbumSummary[] };

export type Album = AlbumSummary & { artist: string; tracks: Track[] };

export type SearchResults = { songs: Track[]; artists: ArtistSummary[] };

export type Charts = { trending: Track[]; newReleases: AlbumSummary[] };

// The library: liked songs, playlists and listening history, kept by the server.

export type PlaylistId = string & { readonly brand: "PlaylistId" };

/** A song in a collection, and when it went in. */
export type SavedTrack = { track: Track; addedAt: number };

/** A playlist without its songs: what the sidebar, the library and the add-to-playlist menu need. */
export type PlaylistSummary = {
  id: PlaylistId;
  name: string;
  /** The songs in playlist order. Gives the count, and which songs the playlist holds. */
  trackIds: TrackId[];
  /** The sum of the known song lengths. */
  durationMs: number;
  /** Artwork for the cover: up to 4 different images, in playlist order. */
  covers: string[];
  importedFrom?: { youtubePlaylistId: string; importedAt: number };
  createdAt: number;
  updatedAt: number;
};

export type Playlist = PlaylistSummary & { tracks: SavedTrack[] };

/** POST /api/playlists. A missing or blank name gets "My playlist #N". */
export type NewPlaylist = { name?: string; tracks?: Track[] };

/**
 * POST /api/playlists/:id/tracks. Songs already in the playlist are left out.
 * `position` and `addedAt` let an undo put a removed song back where and as it was.
 */
export type AddTracks = { tracks: Track[]; position?: number; addedAt?: number };

/**
 * PATCH /api/playlists/:id/tracks/:position moves that song to `to`.
 * `trackId` is the song the UI believes is at the position; the server refuses the move when it is not.
 */
export type MoveTrack = { to: number; trackId: TrackId };

/** PUT /api/likes/:id. `likedAt` lets an undo restore a song's place in Liked songs. */
export type Like = { track: Track; likedAt?: number };

/** PUT /api/plays/:id. The UI sends one report per listen, again as it goes on; the last one wins. */
export type PlayReport = {
  track: Track;
  /** When the listen started. */
  playedAt: number;
  /** Time actually heard. Seeking does not count. */
  msListened: number;
  /** Where the song is now, for the resume card. */
  positionMs: number;
  /** The song played to its end. */
  ended: boolean;
};

export type HistoryEntry = {
  id: string;
  track: Track;
  playedAt: number;
  msListened: number;
  ended: boolean;
};

/** GET /api/history. `next` is the `before` value for the next page, null on the last page. */
export type HistoryPage = { entries: HistoryEntry[]; next: number | null };

/** GET /api/plays/last: the song to offer on the resume card. */
export type LastPlay = { track: Track; playedAt: number; positionMs: number };

// Importing a YouTube playlist.

/** A music video swapped for the official audio of the same song. */
export type ImportSwap = { from: Track; to: Track };

/** GET /api/import/preview?url=: what importing a YouTube playlist would save. */
export type ImportPreview = {
  youtubePlaylistId: string;
  /** The playlist's name on YouTube. */
  name: string;
  /** The songs to save in playlist order, after the swaps, each song once. */
  tracks: Track[];
  /** The sum of the known song lengths. */
  durationMs: number;
  swaps: ImportSwap[];
  /** Deleted or blocked videos, left out. */
  skipped: number;
  /** Videos left out because the same song came earlier in the playlist. */
  duplicates: number;
};

/** POST /api/import: save the songs of a preview as a new playlist. */
export type ImportRequest = { youtubePlaylistId: string; name: string; tracks: Track[] };

// Downloads: YouTube songs saved on this computer, so they play with no connection.

/** Where a download stands. A song that is not in the list is not downloaded. */
export type DownloadStatus =
  | { state: "queued" }
  | { state: "downloading"; percent: number }
  | { state: "done"; bytes: number; savedAt: number }
  | { state: "failed"; reason: string };

/** GET /api/downloads: every song the user asked to download, the latest request first. */
export type Download = { track: Track; requestedAt: number; status: DownloadStatus };

/**
 * POST /api/downloads. Songs already downloaded or on their way stay as they are; a failed one tries
 * again. Local files are on this computer already, so they are refused.
 */
export type NewDownloads = { tracks: Track[] };

// Local files: songs in the user's own music folders, read by the server.

/** One finished scan of the music folders. */
export type LocalScan = {
  finishedAt: number;
  /** Songs in the folders after the scan. */
  songs: number;
  added: number;
  removed: number;
  /** Folders that could not be read, such as a drive that is not plugged in. Their songs are kept. */
  unreadable: string[];
};

/** GET /api/local: the music folders, how scanning goes, and every song found, newest first. */
export type LocalLibrary = {
  folders: string[];
  /** Songs found so far while a scan runs; null when none runs. */
  scanning: { found: number } | null;
  lastScan: LocalScan | null;
  tracks: SavedTrack[];
};

/** PUT /api/local/folders: absolute paths of folders on the server's computer. Saving starts a scan. */
export type MusicFolders = { folders: string[] };

// Recommendations: suggestions, radios, mixes and the year in review, built from the owner's plays.

/** A list made for the owner on Home, rebuilt each day (the weekly one each Monday). */
export type Mix = {
  id: string;
  title: string;
  /** One line on what is inside. */
  line: string;
  /** Artwork for the cover: up to 4 different images. */
  covers: string[];
  tracks: Suggestion[];
};

/** GET /api/mixes. `playsToGo`: how many more plays until the mixes have enough to go on. */
export type Mixes = { mixes: Mix[]; playsToGo: number };

/**
 * GET /api/radio/:from/:id: songs to start a radio with. More come from autoplay. A song's radio
 * needs no call: the song plays, and autoplay's suggestions follow it.
 */
export type RadioFrom = "artist" | "playlist";

export type YearSong = { track: Track; plays: number };
export type YearArtist = { id: string; name: string; artworkUrl: string; plays: number };

/** GET /api/year/:year: a year of listening. A play counts once it lasts 30 s or reaches the end. */
export type YearReview = {
  year: number;
  /** Every year with plays, newest first. */
  years: number[];
  minutes: number;
  plays: number;
  songs: number;
  artists: number;
  topSongs: YearSong[];
  topArtists: YearArtist[];
};
