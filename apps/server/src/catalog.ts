import {
  type Album,
  type Artist,
  type ArtistSummary,
  type Charts,
  type LinkProblem,
  problemText,
  type SearchResults,
  type Track,
  type VideoId,
} from "@looptone/core";
import { Innertube, YTNodes } from "youtubei.js";
import {
  fromFlatPlaylist,
  type Node,
  type TopCard,
  text,
  toAlbum,
  toArtist,
  toPlaylist,
  topCardArtist,
  toTrack,
  toTracks,
  type YoutubePlaylist,
} from "./map";
import { runYtDlp, type YtDlp } from "./streams";

/** The "Trending 20" playlist of a country, and its 40 top artists. */
export type CountryCharts = { trendingListId: string | null; topArtists: ArtistSummary[] };

export type Catalog = {
  search(query: string): Promise<SearchResults>;
  /** Songs only: official audio from the artists' own uploads. */
  searchSongs(query: string): Promise<Track[]>;
  artist(id: string): Promise<Artist>;
  album(id: string): Promise<Album>;
  upNext(videoId: string): Promise<Track[]>;
  /** Trending songs and new releases, in the region YouTube picks from this computer's IP. */
  charts(): Promise<Charts>;
  /**
   * One country's YouTube Music charts (TW, US). Unlike charts(), these follow the country asked
   * for, not the IP: YouTube ignores the session's region on the explore page, and honours it here.
   */
  countryCharts(country: string): Promise<CountryCharts>;
  /** Every page of a playlist. Throws a LinkError when it is private or does not exist. */
  playlist(listId: string): Promise<YoutubePlaylist>;
  /** One song by its video id, or null when YouTube has no such video. */
  song(videoId: VideoId): Promise<Track | null>;
};

/** A link YouTube answered, but with nothing Looptone can use. */
export class LinkError extends Error {
  constructor(readonly problem: LinkProblem) {
    super(problemText(problem));
  }
}

type Shelf = {
  type?: string;
  title?: Node["title"];
  header?: { title?: Node["title"] };
  contents?: Node[];
};

const shelfTitle = (s: Shelf) => text(s.title ?? s.header?.title);
const findShelf = (sections: unknown, title: string) =>
  ((sections ?? []) as Shelf[]).find((s) => shelfTitle(s) === title);

let client: Promise<Innertube> | undefined;
/** One shared InnerTube session. Reset after a failure so that the next call starts a new one. */
export function innertube(): Promise<Innertube> {
  client ??= Innertube.create({ retrieve_player: false }).catch((e) => {
    client = undefined;
    throw e;
  });
  return client;
}

/** The rows a search found. When YouTube corrects a typo, a box that says so comes before them. */
export const firstShelf = (r: { contents?: unknown }) =>
  (r.contents as Shelf[] | undefined)?.find((s) => s.type === "MusicShelf")?.contents;

/**
 * YouTube Music answered with an empty page. The web client's alert says whether the playlist is
 * private or gone. With no alert the empty page was a fluke, and the caller falls back to yt-dlp.
 */
async function whyUnreadable(listId: string): Promise<Error> {
  const page = await (await innertube()).actions.execute("/browse", { browseId: `VL${listId}` });
  const alerts = JSON.stringify((page.data as { alerts?: unknown }).alerts ?? []);
  if (/private/i.test(alerts)) return new LinkError("private");
  if (/does not exist/i.test(alerts)) return new LinkError("no-playlist");
  return new Error(`YouTube Music gave an empty page for ${listId}`);
}

async function readMusicPlaylist(listId: string): Promise<YoutubePlaylist> {
  let page = await (await innertube()).music.getPlaylist(listId);
  const header = page.header as unknown as Node | undefined;
  if (!header && !page.contents?.length) throw await whyUnreadable(listId);
  const rows: Node[] = [];
  for (;;) {
    for (const node of (page.contents ?? []) as unknown as Node[])
      if (node.type === "MusicResponsiveListItem") rows.push(node);
    if (!page.has_continuation) break;
    page = await page.getContinuation();
  }
  return toPlaylist(header, rows);
}

async function ytDlpPlaylist(listId: string): Promise<YoutubePlaylist> {
  const url = `https://www.youtube.com/playlist?list=${listId}`;
  const { out, err, code } = await runYtDlp(["--flat-playlist", "-J", url]);
  if (code === 0) return fromFlatPlaylist(JSON.parse(out));
  if (/private/i.test(err)) throw new LinkError("private");
  if (/does not exist/i.test(err)) throw new LinkError("no-playlist");
  throw new Error(`yt-dlp could not read ${listId}: ${err.trim().slice(0, 300)}`);
}

/**
 * YouTube's own search through yt-dlp: videos rather than YouTube Music's songs, and no artists,
 * but enough to find a song and play it. yt-dlp's YouTube Music search takes half a minute and
 * leaves out artists, lengths and covers, so it is no use here.
 */
export async function ytDlpSearch(query: string, ytDlp: YtDlp = runYtDlp): Promise<Track[]> {
  const { out, err, code } = await ytDlp(["--flat-playlist", "-J", `ytsearch20:${query}`]);
  if (code !== 0) throw new Error(`yt-dlp could not search: ${err.trim().slice(0, 300)}`);
  return fromFlatPlaylist(JSON.parse(out)).tracks;
}

/** YouTube Music's top result when it is an artist. A failure here only costs the artist card. */
async function searchTopArtist(yt: Innertube, query: string): Promise<ArtistSummary | null> {
  try {
    const all = (await yt.music.search(query)).contents as unknown as TopCard[] | undefined;
    return topCardArtist(all?.find((s) => s.type === "MusicCardShelf"));
  } catch (e) {
    console.warn("youtubei.js could not find the top result:", (e as Error).message);
    return null;
  }
}

export const youtubeMusic: Catalog = {
  /**
   * youtubei.js searches YouTube Music; when it breaks, yt-dlp still finds songs. The unfiltered
   * search gives only the top result: its own artists and songs are too few and mixed with fan
   * profiles, so the filtered searches still fill the lists.
   */
  async search(query) {
    try {
      const yt = await innertube();
      const [songs, artists, topArtist] = await Promise.all([
        youtubeMusic.searchSongs(query),
        yt.music.search(query, { type: "artist" }),
        searchTopArtist(yt, query),
      ]);
      return {
        songs,
        artists: (firstShelf(artists) ?? []).flatMap((n) => toArtist(n) ?? []),
        topArtist,
      };
    } catch (e) {
      console.warn("youtubei.js could not search, trying yt-dlp:", (e as Error).message);
      return { songs: await ytDlpSearch(query), artists: [], topArtist: null };
    }
  },

  async searchSongs(query) {
    return toTracks(firstShelf(await (await innertube()).music.search(query, { type: "song" })));
  },

  async artist(id) {
    const page = await (await innertube()).music.getArtist(id);
    const header = page.header as unknown as Node | undefined;
    const name = text(header?.title);
    const sections = page.sections as unknown;
    const albums = [
      ...(findShelf(sections, "Albums")?.contents ?? []),
      ...(findShelf(sections, "Singles & EPs")?.contents ?? []),
    ];
    return {
      id,
      name,
      artworkUrl: header ? (toArtist({ ...header, id })?.artworkUrl ?? "") : "",
      topSongs: toTracks(findShelf(sections, "Top songs")?.contents, { artists: [{ id, name }] }),
      albums: albums.flatMap((n) => toAlbum(n) ?? []),
    };
  },

  async album(id) {
    const page = await (await innertube()).music.getAlbum(id);
    const header = page.header as unknown as Node & { strapline_text_one?: Node["title"] };
    const summary = toAlbum({ ...header, id });
    const artist = text(header?.strapline_text_one);
    const artworkUrl = summary?.artworkUrl ?? "";
    return {
      id,
      title: summary?.title ?? "",
      subtitle: summary?.subtitle ?? "",
      artworkUrl,
      artist,
      // Album rows carry no artwork and often no artist: take them from the album.
      tracks: toTracks(page.contents as unknown as Node[], {
        artists: [{ id: "", name: artist }],
        album: { id, name: summary?.title ?? "" },
        artworkUrl,
      }),
    };
  },

  async upNext(videoId) {
    const panel = await (await innertube()).music.getUpNext(videoId);
    // The first entry is the song itself.
    return toTracks(panel.contents as unknown as Node[]).filter((t) => t.id !== videoId);
  },

  /** youtubei.js reads YouTube Music's view of the playlist; yt-dlp is the fallback. */
  async playlist(listId) {
    try {
      return await readMusicPlaylist(listId);
    } catch (e) {
      if (e instanceof LinkError) throw e;
      console.warn(`youtubei.js could not read ${listId}, trying yt-dlp:`, (e as Error).message);
      return await ytDlpPlaylist(listId);
    }
  },

  async song(videoId) {
    try {
      const panel = await (await innertube()).music.getUpNext(videoId, false);
      const track = toTrack((panel.contents?.[0] ?? {}) as unknown as Node);
      return track?.id === videoId ? track : null;
    } catch (e) {
      if (/queue was empty/i.test((e as Error).message)) return null;
      throw e;
    }
  },

  async countryCharts(country) {
    const res = await (await innertube()).actions.execute("/browse", {
      browseId: "FEmusic_charts",
      formData: { selectedValues: [country] },
      client: "YTMUSIC",
      parse: true,
    });
    const shelves = (res.contents_memo?.getType(YTNodes.MusicCarouselShelf) ?? []) as unknown;
    const top = findShelf(shelves, "Top artists");
    const videos = findShelf(shelves, "Video charts");
    const trending = (videos?.contents ?? []).find((n) => text(n.title).startsWith("Trending"));
    return {
      trendingListId: trending?.id?.replace(/^VL/, "") || null,
      topArtists: (top?.contents ?? []).flatMap((n) => toArtist(n) ?? []),
    };
  },

  async charts() {
    const explore = await (await innertube()).music.getExplore();
    const sections = explore.sections as unknown;
    return {
      trending: toTracks(findShelf(sections, "Trending")?.contents),
      newReleases: (findShelf(sections, "New albums & singles")?.contents ?? []).flatMap(
        (n) => toAlbum(n) ?? [],
      ),
    };
  },
};
