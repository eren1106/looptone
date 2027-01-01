// Every read the screens make, with its cache key and how long its answer stays fresh. A screen
// visited again shows the cached answer at once; past its fresh time it is asked again quietly.
import type { Language, StatsRange } from "@looptone/core";
import { QueryClient, queryOptions } from "@tanstack/react-query";
import {
  getAbout,
  getAlbum,
  getArtist,
  getArtistPlaylists,
  getCharts,
  getFavouriteArtists,
  getForYou,
  getImportPreview,
  getLastPlay,
  getLyrics,
  getRecent,
  getSong,
  getStats,
  getStatsDay,
  getSuggestedArtists,
  getTaste,
  getYtDlpStatus,
  HttpError,
  LinkFailed,
  search,
} from "./api";
import { readyUpdate } from "./platform";

const MINUTE = 60_000;

/** YouTube answers: charts, artists, albums and searches change slowly. */
export const YOUTUBE_STALE = 5 * MINUTE;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: YOUTUBE_STALE,
      gcTime: 30 * MINUTE,
      // One more try for a hiccup. A refusal (a bad id, a private playlist) won't change.
      retry: (failures, error) =>
        failures < 1 &&
        !(error instanceof LinkFailed) &&
        !(error instanceof HttpError && error.status < 500),
      // A desktop window gains focus all the time: that alone should not ask YouTube again.
      refetchOnWindowFocus: false,
    },
  },
});

/** The owner's own listening changes with every song, so it is always asked again on a visit. */
const LIVE = { staleTime: 0 };

export const queries = {
  charts: () => queryOptions({ queryKey: ["charts"], queryFn: getCharts }),
  forYou: () => queryOptions({ queryKey: ["for-you"], queryFn: getForYou }),
  artist: (id: string) => queryOptions({ queryKey: ["artist", id], queryFn: () => getArtist(id) }),
  artistPlaylists: (id: string) =>
    queryOptions({ queryKey: ["artist-playlists", id], queryFn: () => getArtistPlaylists(id) }),
  album: (id: string) => queryOptions({ queryKey: ["album", id], queryFn: () => getAlbum(id) }),
  search: (query: string) =>
    queryOptions({ queryKey: ["search", query], queryFn: () => search(query) }),
  /** The song of a pasted song link. */
  song: (videoId: string) =>
    queryOptions({ queryKey: ["song", videoId], queryFn: () => getSong(videoId) }),
  /** What importing a pasted playlist would save. Reading it can take several seconds. */
  importPreview: (listId: string) =>
    queryOptions({ queryKey: ["import-preview", listId], queryFn: () => getImportPreview(listId) }),
  /** The server keeps found lyrics, so asking again is cheap, and an "offline" answer heals. */
  lyrics: (trackId: string) =>
    queryOptions({ queryKey: ["lyrics", trackId], queryFn: () => getLyrics(trackId), ...LIVE }),
  stats: (range: StatsRange) =>
    queryOptions({ queryKey: ["stats", range], queryFn: () => getStats(range), ...LIVE }),
  /** Home's artists: changes as the owner plays. */
  favouriteArtists: () =>
    queryOptions({ queryKey: ["favourite-artists"], queryFn: getFavouriteArtists, ...LIVE }),
  statsDay: (day: string) =>
    queryOptions({ queryKey: ["stats-day", day], queryFn: () => getStatsDay(day), ...LIVE }),
  recent: (limit: number) =>
    queryOptions({ queryKey: ["recent", limit], queryFn: () => getRecent(limit), ...LIVE }),
  lastPlay: () => queryOptions({ queryKey: ["last-play"], queryFn: getLastPlay, ...LIVE }),
  /** Changes only when the owner saves new picks, which updates this cache itself. */
  taste: () => queryOptions({ queryKey: ["taste"], queryFn: getTaste, staleTime: Infinity }),
  about: () => queryOptions({ queryKey: ["about"], queryFn: getAbout, staleTime: Infinity }),
  /** The newer Looptone that installs when the desktop app closes: it may have come just now. */
  appUpdate: () => queryOptions({ queryKey: ["app-update"], queryFn: readyUpdate, ...LIVE }),
  /** Asked again on each visit to About: an update may have happened outside the app. */
  ytDlp: () => queryOptions({ queryKey: ["yt-dlp"], queryFn: getYtDlpStatus, ...LIVE }),
  suggestedArtists: (languages: readonly Language[]) =>
    queryOptions({
      queryKey: ["suggested-artists", [...languages].sort()],
      queryFn: () => getSuggestedArtists(languages),
    }),
};
