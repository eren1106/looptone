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
  id?: string;
  video_id?: string;
  item_type?: string;
  title?: Text;
  name?: string;
  subtitle?: Text;
  duration?: { seconds?: number };
  artists?: Person[];
  authors?: Person[];
  author?: string | Person;
  album?: { id?: string; name?: string };
  thumbnail?: Thumb[] | { contents?: Thumb[] };
  thumbnails?: Thumb[];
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
  const album =
    node.album?.id && node.album.name
      ? { id: node.album.id, name: node.album.name }
      : fallback.album;
  return {
    videoId,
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

export function toAlbum(node: Node): AlbumSummary | null {
  if (!node.id) return null;
  return {
    id: node.id,
    title: text(node.title),
    subtitle: text(node.subtitle),
    artworkUrl: artwork(node),
  };
}
