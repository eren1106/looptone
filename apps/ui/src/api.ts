import {
  type About,
  type AddTracks,
  type Album,
  type AlbumSummary,
  type Artist,
  type ArtistSummary,
  type Charts,
  type DayStats,
  type Download,
  type ImportPreview,
  type ImportRequest,
  isLinkProblem,
  type KaraokeMade,
  type KaraokeSetup,
  type KaraokeSongs,
  type KaraokeVoices,
  type Language,
  type LastPlay,
  type Like,
  type LinkProblem,
  type LocalLibrary,
  type Lyrics,
  type MoveInList,
  type MoveTrack,
  type MusicFolders,
  type NewDownloads,
  type NewPlaylist,
  type Playlist,
  type PlaylistId,
  type PlaylistSummary,
  type PlayReport,
  problemText,
  type RadioFrom,
  type SavedTrack,
  type SearchResults,
  type SongList,
  type Stats,
  type StatsRange,
  type Suggestion,
  type TastePicks,
  type Track,
  type TrackId,
  type UpdateResult,
  type VideoId,
  type YtDlpStatus,
} from "@looptone/core";

/**
 * The server answered, and refused. `status` tells a playlist that changed (409) from one that is
 * gone (404), YouTube out of reach (502) and YouTube refusing searches (429) from the rest.
 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    what: string,
  ) {
    super(`${what} answered ${status}`);
  }
}

/**
 * The Looptone server answered a catalog request, but could not get it from YouTube: most likely no
 * internet connection. A request that never reached the server throws a TypeError instead.
 */
export const youtubeUnreachable = (error: unknown): boolean =>
  error instanceof HttpError && error.status === 502;

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new HttpError(res.status, path);
  return (await res.json()) as T;
}

const JSON_HEADERS = { "content-type": "application/json" };

/** A library write. Throws an HttpError when the server refuses, a TypeError when it cannot be reached. */
async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    ...(body === undefined ? {} : { headers: JSON_HEADERS, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new HttpError(res.status, `${method} ${path}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const search = (query: string) =>
  get<SearchResults>(`/api/search?q=${encodeURIComponent(query)}`);

/** A pasted link could not be used. `problem` says why. */
export class LinkFailed extends Error {
  constructor(readonly problem: LinkProblem) {
    super(problemText(problem));
  }
}

/** Why a link request failed, for an error of unknown origin. */
export const linkProblem = (error: unknown): LinkProblem =>
  error instanceof LinkFailed ? error.problem : "offline";

/**
 * A request about a pasted link. It throws a LinkFailed: the server's problem when it gave one, else
 * "youtube" for another server error and "offline" when the server could not be reached.
 */
async function linkGet<T>(path: string): Promise<T> {
  const res = await fetch(path).catch(() => null);
  if (!res) throw new LinkFailed("offline");
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => null)) as { problem?: unknown } | null;
  throw new LinkFailed(isLinkProblem(body?.problem) ? body.problem : body ? "youtube" : "offline");
}

/** What importing a pasted playlist would save. Reading it can take several seconds. */
export function getImportPreview(listId: string): Promise<ImportPreview> {
  const url = `https://www.youtube.com/playlist?list=${listId}`;
  return linkGet<ImportPreview>(`/api/import/preview?url=${encodeURIComponent(url)}`);
}

export const postImport = (request: ImportRequest) =>
  send<Playlist>("POST", "/api/import", request);

/** The song of a pasted song link. */
export const getSong = (id: string) => linkGet<Track>(`/api/song/${id}`);

export const getCharts = () => get<Charts>("/api/charts");

/** The first-launch picks, or null until the owner saved or skipped them. */
export const getTaste = () => get<TastePicks | null>("/api/taste");
export const putTaste = (picks: TastePicks) => send<void>("PUT", "/api/taste", picks);
/** Popular artists in these languages, to pick from. */
export const getFavouriteArtists = () => get<ArtistSummary[]>("/api/favourite-artists");
export const getSuggestedArtists = (languages: readonly Language[]) =>
  get<ArtistSummary[]>(`/api/taste/artists?languages=${languages.join(",")}`);

export const getArtist = (id: string) => get<Artist>(`/api/artist/${encodeURIComponent(id)}`);
/** Every playlist of a channel. Takes a few seconds. */
export const getArtistPlaylists = (id: string) =>
  get<AlbumSummary[]>(`/api/artist/${encodeURIComponent(id)}/playlists`);
export const getAlbum = (id: string) => get<Album>(`/api/album/${encodeURIComponent(id)}`);
/** Songs to follow `id`, ranked by the owner's listening, each with why it is there. */
export const getSuggestions = (id: VideoId) => get<Suggestion[]>(`/api/suggestions/${id}`);
/** Home's "For you". Empty until the owner likes or finishes a song. */
export const getForYou = () => get<Suggestion[]>("/api/for-you");
export const getRadio = (from: RadioFrom, id: string) =>
  get<Suggestion[]>(`/api/radio/${from}/${encodeURIComponent(id)}`);
export const getStats = (range: StatsRange) => get<Stats>(`/api/stats/${range}`);
export const getStatsDay = (day: string) => get<DayStats>(`/api/stats/day/${day}`);

export const getAbout = () => get<About>("/api/about");
/** Asks GitHub for the newest release, so it can take a few seconds. */
export const getYtDlpStatus = () => get<YtDlpStatus>("/api/tools/yt-dlp");

/** The server answers 409 with yt-dlp's reason when the update fails. */
export async function updateYtDlp(): Promise<UpdateResult> {
  const res = await fetch("/api/tools/yt-dlp/update", { method: "POST" });
  if (!res.ok && res.status !== 409) throw new HttpError(res.status, "yt-dlp update");
  return (await res.json()) as UpdateResult;
}

/** The server always answers with one of the 5 states. A failed request means no connection. */
export async function getLyrics(id: string): Promise<Lyrics> {
  const res = await fetch(`/api/lyrics/${encodeURIComponent(id)}`).catch(() => null);
  return res?.ok ? ((await res.json()) as Lyrics) : { kind: res ? "none" : "offline" };
}
/** Move a song in Liked songs, Downloaded or Local files. */
export const patchSong = (list: SongList, id: TrackId, move: MoveInList) =>
  send<void>("PATCH", `/api/lists/${list}/${id}`, move);
/** "Not for me": the song is no longer suggested. */
export const putDislike = (track: Track) =>
  send<void>("PUT", `/api/dislikes/${track.id}`, { track });
export const deleteDislike = (id: TrackId) => send<void>("DELETE", `/api/dislikes/${id}`);
export const streamUrl = (id: TrackId) => `/stream/${id}`;
/** A song without these voices, once karaoke has made it. */
export const karaokeUrl = (id: TrackId, voices: KaraokeVoices) => `/stream/${id}/karaoke/${voices}`;

export const getKaraokeSetup = () => get<KaraokeSetup>("/api/karaoke");
/** The model that takes these voices out, for the page to run. */
export const karaokeModelUrl = (voices: KaraokeVoices) => `/api/karaoke/${voices}/model`;
/** Start downloading a model. Answers with the setup at once. */
export const postKaraokeModel = (voices: KaraokeVoices) =>
  send<KaraokeSetup>("POST", karaokeModelUrl(voices), {});
/** Delete a model and every instrumental made with it. */
export const deleteKaraokeModel = (voices: KaraokeVoices) =>
  send<KaraokeSetup>("DELETE", karaokeModelUrl(voices));
export const deleteKaraokeSongs = () => send<KaraokeSetup>("DELETE", "/api/karaoke/songs");
export const deleteKaraokeSong = ({ id, voices }: Pick<KaraokeMade, "id" | "voices">) =>
  send<KaraokeSetup>("DELETE", `/api/karaoke/${voices}/songs/${id}`);
/** Every instrumental made, the newest first. */
export const getKaraokeMade = () => get<KaraokeMade[]>("/api/karaoke/made");
export const getKaraokeSongs = (ids: readonly TrackId[]) =>
  get<KaraokeSongs>(`/api/karaoke/songs?ids=${ids.join(",")}`);

/** Keep an instrumental the page made, an Ogg Opus file, with its song. Answers with the setup. */
export async function putKaraokeSong(
  voices: KaraokeVoices,
  track: Track,
  file: Blob,
): Promise<KaraokeSetup> {
  const path = `/api/karaoke/${voices}/songs/${track.id}`;
  const res = await fetch(path, {
    method: "PUT",
    headers: {
      "content-type": "audio/ogg",
      "x-looptone-track": encodeURIComponent(JSON.stringify(track)),
    },
    body: file,
  });
  if (!res.ok) throw new HttpError(res.status, `PUT ${path}`);
  return res.json() as Promise<KaraokeSetup>;
}

/**
 * Ask the server to get stream URLs ahead of time: for the queue's next songs, or as a `guess` at
 * what the user will play. Fire and forget.
 */
export function prefetch(ids: readonly VideoId[], guess = false): void {
  fetch("/api/prefetch", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ ids, guess }),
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
export const putLike = (like: Like) => send<SavedTrack>("PUT", `/api/likes/${like.track.id}`, like);
export const deleteLike = (id: TrackId) => send<void>("DELETE", `/api/likes/${id}`);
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
export const deleteTrack = (id: PlaylistId, position: number, trackId: TrackId) =>
  send<Playlist>("DELETE", `/api/playlists/${id}/tracks/${position}?trackId=${trackId}`);
export const patchTrack = (id: PlaylistId, from: number, move: MoveTrack) =>
  send<Playlist>("PATCH", `/api/playlists/${id}/tracks/${from}`, move);

export const getDownloads = () => get<Download[]>("/api/downloads");
/** Queue songs to download. Answers with the whole list. */
export const postDownloads = (request: NewDownloads) =>
  send<Download[]>("POST", "/api/downloads", request);
export const deleteDownload = (id: TrackId) => send<void>("DELETE", `/api/downloads/${id}`);
/** Open the file manager at a song's file on the computer that runs Looptone. */
export const revealFile = (id: TrackId) => send<void>("POST", `/api/files/${id}/reveal`, {});

export const getLocal = () => get<LocalLibrary>("/api/local");
export const postScan = () => send<LocalLibrary>("POST", "/api/local/scan");

/** The server would not use a music folder. The message says why and what to do. */
export class FolderRefused extends Error {}

/** Save the music folders, which starts a scan. Throws a FolderRefused for a folder it can't use. */
export async function putMusicFolders(request: MusicFolders): Promise<LocalLibrary> {
  const res = await fetch("/api/local/folders", {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify(request),
  });
  if (res.status === 400) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    throw new FolderRefused(
      typeof body?.error === "string" ? body.error : "That folder can't be used.",
    );
  }
  if (!res.ok) throw new HttpError(res.status, "PUT /api/local/folders");
  return (await res.json()) as LocalLibrary;
}
