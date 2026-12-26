import { expect, test } from "bun:test";
import { firstShelf, ytDlpSearch } from "./catalog";
import type { YtDlp } from "./streams";

test("the yt-dlp search finds playable videos and skips live streams", async () => {
  let asked: string[] = [];
  const ytDlp: YtDlp = async (args) => {
    asked = args;
    const entries = [
      {
        id: "jNQXAC9IVRw",
        title: "Mock Song (Official Audio)",
        channel: "Mock Artist",
        channel_id: "UCmock",
        duration: 215,
        thumbnails: [{ url: "https://i.ytimg.com/vi/jNQXAC9IVRw/hq720.jpg", width: 720 }],
      },
      { id: "De6HUC8iR58", title: "Mock radio, live", channel: "Mock Radio", duration: null },
    ];
    return { out: JSON.stringify({ entries }), err: "", code: 0 };
  };
  const songs = await ytDlpSearch("mock song", ytDlp);
  expect(asked).toEqual(["--flat-playlist", "-J", "ytsearch20:mock song"]);
  expect(songs.map((s) => [s.id, s.title, s.artists[0]?.name, s.durationMs])).toEqual([
    ["jNQXAC9IVRw", "Mock Song (Official Audio)", "Mock Artist", 215_000],
  ]);
});

test("a failed yt-dlp search says why", async () => {
  const ytDlp: YtDlp = async () => ({ out: "", err: "ERROR: Unable to connect\n", code: 1 });
  await expect(ytDlpSearch("mock", ytDlp)).rejects.toThrow("Unable to connect");
});

test("a search with a typo shows the songs, not the box that corrects it", () => {
  const correction = { type: "ItemSection", contents: [{ type: "ShowingResultsFor" }] };
  const found = { type: "MusicShelf", contents: [{ id: "kAw9xGI8vgk" }] };
  expect(firstShelf({ contents: [correction, found] })).toEqual(found.contents);
  expect(firstShelf({ contents: [correction] })).toBeUndefined();
});
