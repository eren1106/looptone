// Map youtubei.js nodes to the Looptone contract. This is the boundary with YouTube's data:
// every field is optional here, and nothing past this file sees a youtubei.js node.
import {
  type AlbumSummary,
  type ArtistSummary,
  parseVideoId,
  type Track,
  type TrackKind,
} from "@looptone/core";

type Text = { text?: string } | string | undefined;
type Thumb = { url: string; width?: number };
type Person = { name?: string; channel_id?: string };

/** The fields Looptone reads from a youtubei.js music item. Every one may be missing. */
export type Node = {
  type?: string;
  id?: string;
  video_id?: string;
  item_type?: string;
  title?: Text;
  name?: string;
  subtitle?: Text;
  second_subtitle?: Text;
  duration?: { seconds?: number };
  artists?: Person[];
  authors?: Person[];
  author?: string | Person;
  album?: { id?: string; name?: string };
  thumbnail?: Thumb[] | { contents?: Thumb[] };
  thumbnails?: Thumb[];
  /** A list row's lines. The second reads "Artist • Album • 3:05". */
  flex_columns?: { title?: { runs?: { text?: string }[] } }[];
};

export const text = (t: Text): string => (typeof t === "string" ? t : (t?.text ?? ""));

/** The largest thumbnail, resized to 544 px when the host supports it. */
export function artwork(node: Pick<Node, "thumbnail" | "thumbnails">): string {
  const list = Array.isArray(node.thumbnail)
    ? node.thumbnail
    : (node.thumbnail?.contents ?? node.thumbnails ?? []);
  const best = list.reduce<Thumb | undefined>(
    (a, b) => ((b.width ?? 0) >= (a?.width ?? 0) ? b : a),
    undefined,
  );
  if (!best) return "";
  return best.url.replace(/=w\d+-h\d+/, "=w544-h544");
}

const KIND: Record<string, TrackKind> = { song: "official-audio", video: "music-video" };

/** Words an unfiltered search puts before the artist to say what the row is. */
const ROW_KINDS = new Set(["Song", "Video", "Episode"]);

/**
 * The artist as plain text, the first part of the row's second line. YouTube links an artist
 * only when they have an artist page, so a singer without one is missing from `artists`.
 */
function plainArtist(node: Node): string {
  const line = (node.flex_columns?.[1]?.title?.runs ?? []).map((r) => r.text ?? "").join("");
  const parts = line.split(" • ").map((part) => part.trim());
  const name = ROW_KINDS.has(parts[0] ?? "") ? parts[1] : parts[0];
  return name ?? "";
}

/** Map a song or video node to a Track. Returns null when the node has no valid video id. */
export function toTrack(node: Node, fallback: Partial<Track> = {}): Track | null {
  const videoId = parseVideoId(node.id ?? node.video_id ?? "");
  if (!videoId) return null;
  const people = node.artists?.length ? node.artists : (node.authors ?? []);
  const artists = people
    .filter((p) => p.name)
    .map((p) => ({ id: p.channel_id ?? "", name: p.name as string }));
  if (artists.length === 0 && typeof node.author === "string") {
    artists.push({ id: "", name: node.author });
  }
  // A page's own artist beats this guess: an album row's second line may hold its play count.
  if (artists.length === 0 && !fallback.artists?.length && plainArtist(node))
    artists.push({ id: "", name: plainArtist(node) });
  const album =
    node.album?.id && node.album.name
      ? { id: node.album.id, name: node.album.name }
      : fallback.album;
  return {
    id: videoId,
    title: text(node.title) || node.name || "",
    artists: artists.length ? artists : (fallback.artists ?? []),
    ...(album ? { album } : {}),
    // 0 means unknown. Artist pages list songs without their length.
    durationMs: (node.duration?.seconds ?? 0) * 1000 || (fallback.durationMs ?? 0),
    artworkUrl: artwork(node) || fallback.artworkUrl || "",
    kind: KIND[node.item_type ?? ""] ?? fallback.kind ?? "official-audio",
  };
}

export function toTracks(nodes: readonly Node[] | undefined, fallback?: Partial<Track>): Track[] {
  return (nodes ?? []).flatMap((n) => toTrack(n, fallback) ?? []);
}

export function toArtist(node: Node): ArtistSummary | null {
  if (!node.id) return null;
  return { id: node.id, name: node.name || text(node.title), artworkUrl: artwork(node) };
}

/** The "Top result" card of an unfiltered YouTube Music search. */
export type TopCard = Node & {
  on_tap?: {
    payload?: {
      browseId?: string;
      browseEndpointContextSupportedConfigs?: {
        browseEndpointContextMusicConfig?: { pageType?: string };
      };
    };
  };
};

/** The top result card's artist, or null when the card is a song, video, album or playlist. */
export function topCardArtist(card: TopCard | undefined): ArtistSummary | null {
  const payload = card?.on_tap?.payload;
  const page = payload?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig;
  if (!payload?.browseId || page?.pageType !== "MUSIC_PAGE_TYPE_ARTIST") return null;
  return toArtist({ ...card, id: payload.browseId });
}

export function toAlbum(node: Node): AlbumSummary | null {
  if (!node.id) return null;
  return {
    id: node.id,
    title: text(node.title),
    subtitle: text(node.subtitle),
    artworkUrl: artwork(node),
  };
}

/** A YouTube playlist as read: its playable entries, and how many were deleted or blocked. */
export type YoutubePlaylist = { name: string; tracks: Track[]; unavailable: number };

/** "21M views • 346 tracks • 22 hours" or "97 songs • 6 hours" → the count. 0 when absent. */
export function entryCount(subtitle: string): number {
  const found = /([\d,.]+)\s+(?:songs?|tracks?|videos?)\b/i.exec(subtitle)?.[1];
  return found ? Number(found.replace(/[,.]/g, "")) || 0 : 0;
}

/**
 * A YouTube Music playlist page. Blocked entries come greyed out with no video id; deleted ones are
 * left out entirely, so only the gap between the header's count and the rows shows them.
 */
export function toPlaylist(header: Node | undefined, rows: readonly Node[]): YoutubePlaylist {
  const tracks = toTracks(rows);
  const hidden = Math.max(0, entryCount(text(header?.second_subtitle)) - rows.length);
  return { name: text(header?.title), tracks, unavailable: rows.length - tracks.length + hidden };
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const UNAVAILABLE_TITLE = /^\[(?:deleted|private) video\]$/i;

/** `yt-dlp --flat-playlist -J` output. Entries without a title or a length are deleted or private. */
export function fromFlatPlaylist(json: unknown): YoutubePlaylist {
  const root = (typeof json === "object" && json !== null ? json : {}) as Record<string, unknown>;
  const entries = (Array.isArray(root.entries) ? root.entries : []) as Record<string, unknown>[];
  const tracks = entries.flatMap((e): Track[] => {
    const videoId = parseVideoId(str(e?.id));
    const title = str(e?.title);
    const seconds = e?.duration;
    if (!videoId || !title || UNAVAILABLE_TITLE.test(title)) return [];
    if (typeof seconds !== "number" || !(seconds > 0)) return [];
    const name = str(e.channel) || str(e.uploader);
    const thumbnails = (Array.isArray(e.thumbnails) ? e.thumbnails : []).filter(
      (t): t is Thumb => typeof t?.url === "string",
    );
    return [
      {
        id: videoId,
        title,
        artists: name ? [{ id: str(e.channel_id), name }] : [],
        durationMs: Math.round(seconds * 1000),
        artworkUrl: artwork({ thumbnails }),
        kind: "music-video",
      },
    ];
  });
  return { name: str(root.title), tracks, unavailable: entries.length - tracks.length };
}
