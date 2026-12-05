import type { Album, Artist, Charts, SearchResults, Track } from "@looptone/core";
import { Innertube } from "youtubei.js";
import { type Node, text, toAlbum, toArtist, toTracks } from "./map";

export type Catalog = {
  search(query: string): Promise<SearchResults>;
  artist(id: string): Promise<Artist>;
  album(id: string): Promise<Album>;
  upNext(videoId: string): Promise<Track[]>;
  charts(): Promise<Charts>;
};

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

export const youtubeMusic: Catalog = {
  async search(query) {
    const yt = await innertube();
    const [songs, artists] = await Promise.all([
      yt.music.search(query, { type: "song" }),
      yt.music.search(query, { type: "artist" }),
    ]);
    const firstShelf = (r: { contents?: unknown }) =>
      (r.contents as Shelf[] | undefined)?.[0]?.contents;
    return {
      songs: toTracks(firstShelf(songs)),
      artists: (firstShelf(artists) ?? []).flatMap((n) => toArtist(n) ?? []),
    };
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
    return toTracks(panel.contents as unknown as Node[]).filter((t) => t.videoId !== videoId);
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
