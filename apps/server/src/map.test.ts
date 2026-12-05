import { expect, test } from "bun:test";
import { artwork, toAlbum, toTrack } from "./map";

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
    videoId: "kAw9xGI8vgk" as never,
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
