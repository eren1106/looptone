import type {
  AddTracks,
  Album,
  Artist,
  Charts,
  LastPlay,
  Like,
  MoveTrack,
  NewPlaylist,
  Playlist,
  PlaylistId,
  PlaylistSummary,
  PlayReport,
  SavedTrack,
  SearchResults,
  Track,
  VideoId,
} from "@looptone/core";

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return (await res.json()) as T;
}

const JSON_HEADERS = { "content-type": "application/json" };

/** The server answered, and refused. `status` tells a playlist that changed (409) from one that is gone (404). */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    what: string,
  ) {
    super(`${what} answered ${status}`);
  }
}

/** A library write. Throws an HttpError when the server refuses, a TypeError when it cannot be reached. */
async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    ...(body === undefined ? {} : { headers: JSON_HEADERS, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new HttpError(res.status, `${method} ${path}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Recent searches, so that Enter reuses the request the debounced search already sent. */
const searches = new Map<string, Promise<SearchResults>>();
const MAX_SEARCHES = 50;

export function search(query: string): Promise<SearchResults> {
  const cached = searches.get(query);
  if (cached) return cached;
  const request = get<SearchResults>(`/api/search?q=${encodeURIComponent(query)}`);
  request.catch(() => searches.delete(query));
  searches.set(query, request);
  if (searches.size > MAX_SEARCHES) searches.delete(searches.keys().next().value as string);
  return request;
}

let charts: Promise<Charts> | undefined;

export function getCharts(): Promise<Charts> {
  charts ??= get<Charts>("/api/charts");
  charts.catch(() => {
    charts = undefined;
  });
  return charts;
}

export const getArtist = (id: string) => get<Artist>(`/api/artist/${encodeURIComponent(id)}`);
export const getAlbum = (id: string) => get<Album>(`/api/album/${encodeURIComponent(id)}`);
export const getUpNext = (id: VideoId) => get<Track[]>(`/api/up-next/${id}`);
export const streamUrl = (id: VideoId) => `/stream/${id}`;

/** Ask the server to get stream URLs ahead of time. Fire and forget. */
export function prefetch(ids: readonly VideoId[]): void {
  fetch("/api/prefetch", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ ids }),
  }).catch(() => {});
}

/**
 * Report a listen. Fire and forget: the same listen is reported again as it goes on, and the
 * server keeps the latest, so a lost report is made up by the next. `keepalive` lets the last
 * report out while the page closes.
 */
export function putPlay(id: string, report: PlayReport, keepalive = false): void {
  fetch(`/api/plays/${id}`, {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify(report),
    keepalive,
  }).catch(() => {});
}

export const getLastPlay = () => get<LastPlay | null>("/api/plays/last");

export const getLikes = () => get<SavedTrack[]>("/api/likes");
export const putLike = (like: Like) =>
  send<SavedTrack>("PUT", `/api/likes/${like.track.videoId}`, like);
export const deleteLike = (id: VideoId) => send<void>("DELETE", `/api/likes/${id}`);
export const getRecent = (limit: number) => get<Track[]>(`/api/recent?limit=${limit}`);

export const getPlaylists = () => get<PlaylistSummary[]>("/api/playlists");

/** One playlist with its songs, or null when it was deleted. */
export async function getPlaylist(id: PlaylistId): Promise<Playlist | null> {
  try {
    return await send<Playlist>("GET", `/api/playlists/${id}`);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  }
}

export const postPlaylist = (playlist: NewPlaylist) =>
  send<Playlist>("POST", "/api/playlists", playlist);
export const patchPlaylist = (id: PlaylistId, name: string) =>
  send<Playlist>("PATCH", `/api/playlists/${id}`, { name });
export const deletePlaylist = (id: PlaylistId) => send<void>("DELETE", `/api/playlists/${id}`);
export const postTracks = (id: PlaylistId, add: AddTracks) =>
  send<Playlist>("POST", `/api/playlists/${id}/tracks`, add);
export const deleteTrack = (id: PlaylistId, position: number, videoId: VideoId) =>
  send<Playlist>("DELETE", `/api/playlists/${id}/tracks/${position}?videoId=${videoId}`);
export const patchTrack = (id: PlaylistId, from: number, move: MoveTrack) =>
  send<Playlist>("PATCH", `/api/playlists/${id}/tracks/${from}`, move);
