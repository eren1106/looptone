import { expect, test } from "bun:test";
import * as fc from "fast-check";
import {
  artwork,
  entryCount,
  fromFlatPlaylist,
  toAlbum,
  toPlaylist,
  topCardArtist,
  toTrack,
} from "./map";

test("a song maps to an official-audio track with its artists, album and length", () => {
  const track = toTrack({
    id: "kAw9xGI8vgk",
    item_type: "song",
    title: "Mock Song",
    duration: { seconds: 125 },
    artists: [{ name: "Mock Artist", channel_id: "UC1" }],
    album: { id: "MPREb_1", name: "Mock Album" },
    thumbnail: {
      contents: [
        { url: "https://x/a=w60-h60-l90", width: 60 },
        { url: "https://x/a=w120-h120-l90", width: 120 },
      ],
    },
  });
  expect(track).toEqual({
    id: "kAw9xGI8vgk" as never,
    title: "Mock Song",
    artists: [{ id: "UC1", name: "Mock Artist" }],
    album: { id: "MPREb_1", name: "Mock Album" },
    durationMs: 125_000,
    artworkUrl: "https://x/a=w544-h544-l90",
    kind: "official-audio",
  });
});

test("a video takes its artists from authors and maps to music-video", () => {
  const track = toTrack({
    id: "hX9S94XsySk",
    item_type: "video",
    title: { text: "Mock Video" },
    authors: [{ name: "Mock Band" }],
  });
  expect(track?.artists).toEqual([{ id: "", name: "Mock Band" }]);
  expect(track?.kind).toBe("music-video");
});

test("a singer with no artist page is read from the song's second line", () => {
  const line = (...runs: string[]) => [{}, { title: { runs: runs.map((text) => ({ text })) } }];
  const track = toTrack({
    id: "kAw9xGI8vgk",
    item_type: "song",
    title: "Mock Song",
    artists: [],
    flex_columns: line("Mock Artist", " • ", "Mock Album", " • ", "3:05"),
  });
  expect(track?.artists).toEqual([{ id: "", name: "Mock Artist" }]);
  // Unfiltered search lines start with the kind of result, which is no artist.
  const labelled = toTrack({
    id: "kAw9xGI8vgk",
    item_type: "song",
    title: "Mock Song",
    flex_columns: line("Song", " • ", "Mock Artist", " • ", "3:05"),
  });
  expect(labelled?.artists).toEqual([{ id: "", name: "Mock Artist" }]);
});

test("missing fields come from the fallback, and a bad id gives null", () => {
  const track = toTrack(
    { id: "De6HUC8iR58", title: "Top Song" },
    { artworkUrl: "cover", artists: [{ id: "UC2", name: "Fallback" }] },
  );
  expect(track?.artworkUrl).toBe("cover");
  expect(track?.artists[0]?.name).toBe("Fallback");
  expect(track?.durationMs).toBe(0);
  expect(toTrack({ id: "nope" })).toBeNull();
});

test("artwork picks the widest image and keeps URLs without a size", () => {
  expect(
    artwork({ thumbnail: [{ url: "https://i.ytimg.com/vi/x/hqdefault.jpg", width: 480 }] }),
  ).toBe("https://i.ytimg.com/vi/x/hqdefault.jpg");
  expect(artwork({})).toBe("");
});

test("an album summary keeps its subtitle", () => {
  expect(
    toAlbum({ id: "MPREb_2", title: { text: "Mock EP" }, subtitle: { text: "EP • 2026" } }),
  ).toEqual({
    id: "MPREb_2",
    title: "Mock EP",
    subtitle: "EP • 2026",
    artworkUrl: "",
  });
});

test("the entry count comes from the playlist header in any of YouTube's wordings", () => {
  expect(entryCount("21M views • 346 tracks • 22 hours")).toBe(346);
  expect(entryCount("97 songs • 6 hours, 5 minutes")).toBe(97);
  expect(entryCount("1,204 videos")).toBe(1204);
  expect(entryCount("1 song • 3 minutes")).toBe(1);
  expect(entryCount("Playlist • 2026")).toBe(0);
  expect(entryCount("")).toBe(0);
});

test("a playlist page counts greyed-out rows and rows the header has but the page hides", () => {
  const row = (id: string, title: string) => ({
    type: "MusicResponsiveListItem",
    id,
    item_type: "video",
    title,
    duration: { seconds: 200 },
    authors: [{ name: "Mock Artist", channel_id: "UC1" }],
  });
  const greyed = { type: "MusicResponsiveListItem", item_type: "unknown", title: "Mock Gone" };
  const playlist = toPlaylist(
    { title: "Mock Mix", second_subtitle: "5 views • 6 tracks • 20 minutes" },
    [row("kAw9xGI8vgk", "Mock Song One"), greyed, row("jNQXAC9IVRw", "Mock Song Two")],
  );
  expect(playlist.name).toBe("Mock Mix");
  expect(playlist.tracks.map((t) => [t.id, t.title, t.kind])).toEqual([
    ["kAw9xGI8vgk", "Mock Song One", "music-video"],
    ["jNQXAC9IVRw", "Mock Song Two", "music-video"],
  ]);
  expect(playlist.unavailable).toBe(1 + 3);
});

test("yt-dlp's flat playlist maps to videos, and deleted or private entries count as unavailable", () => {
  const playlist = fromFlatPlaylist({
    title: "Mock Mix",
    entries: [
      {
        id: "kAw9xGI8vgk",
        title: "Mock Artist - Mock Song [Official Video]",
        duration: 201.4,
        channel: "Mock Artist",
        channel_id: "UC1",
        thumbnails: [
          { url: "https://i.example.test/small.jpg", width: 168 },
          { url: "https://i.example.test/big.jpg", width: 336 },
          { width: 999 },
        ],
      },
      { id: "jNQXAC9IVRw", title: null, duration: null },
      { id: "De6HUC8iR58", title: "[Deleted video]", duration: 10 },
      { id: "bad", title: "Mock Song", duration: 10 },
      { id: "dQw4w9WgXcQ", title: "Mock Song Two", duration: 90, uploader: "Mock Uploader" },
    ],
  });
  expect(playlist).toEqual({
    name: "Mock Mix",
    tracks: [
      {
        id: "kAw9xGI8vgk" as never,
        title: "Mock Artist - Mock Song [Official Video]",
        artists: [{ id: "UC1", name: "Mock Artist" }],
        durationMs: 201_400,
        artworkUrl: "https://i.example.test/big.jpg",
        kind: "music-video",
      },
      {
        id: "dQw4w9WgXcQ" as never,
        title: "Mock Song Two",
        artists: [{ id: "", name: "Mock Uploader" }],
        durationMs: 90_000,
        artworkUrl: "",
        kind: "music-video",
      },
    ],
    unavailable: 3,
  });
  expect(fromFlatPlaylist(null)).toEqual({ name: "", tracks: [], unavailable: 0 });
});

test("a top result card for an artist maps to that artist; any other card gives null", () => {
  const artistPage = { browseEndpointContextMusicConfig: { pageType: "MUSIC_PAGE_TYPE_ARTIST" } };
  const card = {
    type: "MusicCardShelf",
    title: { text: "Mock Artist" },
    thumbnail: { contents: [{ url: "https://x/a=w120-h120-p-l90-rj", width: 120 }] },
    on_tap: { payload: { browseId: "UCmock", browseEndpointContextSupportedConfigs: artistPage } },
  };
  expect(topCardArtist(card)).toEqual({
    id: "UCmock",
    name: "Mock Artist",
    artworkUrl: "https://x/a=w544-h544-p-l90-rj",
  });
  const song = { ...card, title: { text: "Mock Song" }, on_tap: { payload: {} } };
  expect(topCardArtist(song)).toBeNull();
  expect(topCardArtist(undefined)).toBeNull();
});

test("a song's artist shows whether or not YouTube links one, whatever stands around the name", () => {
  const word = fc.constantFrom("Mock", "Artist", "模擬", "Song", "모의", "& the", "Video");
  const name = fc.array(word, { minLength: 2, maxLength: 4 }).map((words) => words.join(" "));
  fc.assert(
    fc.property(
      name,
      fc.constantFrom(null, "Song", "Video", "Episode"),
      fc.array(fc.constantFrom("Mock Album", "3:05", "21M plays"), { maxLength: 3 }),
      fc.boolean(),
      (artist, kind, rest, linked) => {
        const parts = [...(kind ? [kind] : []), artist, ...rest];
        const runs = parts.flatMap((text, i) => (i ? [{ text: " • " }, { text }] : [{ text }]));
        const track = toTrack({
          id: "kAw9xGI8vgk",
          item_type: "song",
          title: "Mock Song",
          artists: linked ? [{ name: artist, channel_id: "UC1" }] : [],
          flex_columns: [{}, { title: { runs } }],
        });
        expect(track?.artists).toEqual([{ id: linked ? "UC1" : "", name: artist }]);
      },
    ),
  );
});
