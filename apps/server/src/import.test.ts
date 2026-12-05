import { describe, expect, test } from "bun:test";
import type {
  ImportPreview,
  LinkFailure,
  Playlist,
  PlaylistSummary,
  SavedTrack,
  Track,
  VideoId,
} from "@looptone/core";
import { createApp } from "./app";
import { type Catalog, LinkError } from "./catalog";
import { openDatabase } from "./db";
import { SWAP_SEARCHES } from "./importer";
import { createLibrary } from "./library";
import type { YoutubePlaylist } from "./map";
import { createStreams } from "./streams";

let next = 0;
const track = (title: string, extra: Partial<Track> = {}): Track => ({
  videoId: `mock_${String(next++).padStart(6, "0")}` as VideoId,
  title,
  artists: [{ id: "UCmock", name: "Mock Artist" }],
  durationMs: 200_000,
  artworkUrl: "https://example.test/cover.jpg",
  kind: "official-audio",
  ...extra,
});
const video = (title: string, extra: Partial<Track> = {}) =>
  track(title, { kind: "music-video", ...extra });

const LIST = "PLmockPlaylist0123456789abcdefABCD";
const link = (list: string) => `https://music.youtube.com/playlist?list=${list}`;

type Fake = {
  playlists?: Record<string, YoutubePlaylist | Error>;
  songs?: Record<string, Track[] | Error>;
  delayMs?: number;
  byId?: Record<string, Track>;
};

function setup(fake: Fake = {}) {
  const queries: string[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const catalog = {
    async playlist(listId: string) {
      const found = fake.playlists?.[listId];
      if (!found) throw new LinkError("no-playlist");
      if (found instanceof Error) throw found;
      return found;
    },
    async searchSongs(query: string) {
      queries.push(query);
      inFlight++;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await Bun.sleep(fake.delayMs ?? 0);
      inFlight--;
      const found = fake.songs?.[query] ?? [];
      if (found instanceof Error) throw found;
      return found;
    },
    async song(videoId: VideoId) {
      return fake.byId?.[videoId] ?? null;
    },
  } as Catalog;
  const app = createApp({
    catalog,
    streams: createStreams([]),
    library: createLibrary(openDatabase(":memory:")),
  });
  const preview = (url: string) =>
    app.request(`/api/import/preview?url=${encodeURIComponent(url)}`);
  const post = (body: unknown) =>
    app.request("/api/import", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  return { app, preview, post, queries, mostInFlight: () => mostInFlight };
}

describe("GET /api/import/preview", () => {
  test("swaps music videos for official audio within 3 s and keeps each song once", async () => {
    const swapped = video("Mock Song One (Official Video)");
    const official = track("Mock Song Two", { durationMs: 180_000 });
    const tooLong = video("Mock Song Three", { durationMs: 240_000 });
    const searchFails = video("Mock Song Four", { durationMs: 150_000 });
    const sameSong = video("Mock Song One (Lyric Video)");
    const audioOne = track("Mock Song One", { durationMs: 201_500 });
    const { preview, queries } = setup({
      playlists: {
        [LIST]: {
          name: "Mock Road Trip",
          tracks: [swapped, official, tooLong, searchFails, sameSong],
          unavailable: 3,
        },
      },
      songs: {
        "Mock Artist Mock Song One": [audioOne],
        "Mock Artist Mock Song Three": [track("Mock Song Three", { durationMs: 230_000 })],
        "Mock Artist Mock Song Four": new Error("YouTube is slow"),
      },
    });

    const res = await preview(link(LIST));
    expect(res.status).toBe(200);
    expect((await res.json()) as ImportPreview).toEqual({
      youtubePlaylistId: LIST,
      name: "Mock Road Trip",
      tracks: [audioOne, official, tooLong, searchFails],
      durationMs: 201_500 + 180_000 + 240_000 + 150_000,
      swaps: [{ from: swapped, to: audioOne }],
      skipped: 3,
      duplicates: 1,
    });
    expect(queries).not.toContain("Mock Artist Mock Song Two");
  });

  test("searches at most SWAP_SEARCHES at once", async () => {
    const tracks = Array.from({ length: 30 }, (_, i) => video(`Mock Song ${i}`));
    const { preview, mostInFlight } = setup({
      playlists: { [LIST]: { name: "Mock", tracks, unavailable: 0 } },
      delayMs: 5,
    });
    expect((await preview(link(LIST))).status).toBe(200);
    expect(mostInFlight()).toBe(SWAP_SEARCHES);
  });

  test("refuses what is not a readable playlist link before asking YouTube", async () => {
    const { preview, queries } = setup();
    const cases: [string, LinkFailure["problem"]][] = [
      ["", "other-link"],
      ["mock song", "other-link"],
      ["https://www.youtube.com/@mockartist", "other-link"],
      [link("RDMM"), "mix"],
      [link("LL"), "liked"],
      [link("LM"), "liked"],
      ["https://www.youtube.com/watch?v=jNQXAC9IVRw&list=RDjNQXAC9IVRw", "mix"],
    ];
    for (const [url, problem] of cases) {
      const res = await preview(url);
      expect(res.status).toBe(400);
      expect(((await res.json()) as LinkFailure).problem).toBe(problem);
    }
    expect(queries).toEqual([]);
  });

  test("says why YouTube would not give the playlist", async () => {
    const { preview } = setup({
      playlists: {
        PLprivateMock: new LinkError("private"),
        PLemptyMock: { name: "Mock", tracks: [], unavailable: 4 },
        PLbrokenMock: new Error("socket hang up"),
      },
    });
    const answer = async (list: string) => {
      const res = await preview(link(list));
      return { status: res.status, body: (await res.json()) as LinkFailure };
    };
    expect(await answer("PLprivateMock")).toEqual({
      status: 403,
      body: {
        problem: "private",
        error: "This playlist is private. Make it unlisted on YouTube, then paste the link again.",
      },
    });
    expect((await answer("PLmissingMock")).body.problem).toBe("no-playlist");
    expect((await answer("PLmissingMock")).status).toBe(404);
    expect((await answer("PLemptyMock")).body.problem).toBe("empty");
    expect((await answer("PLbrokenMock")).body.problem).toBe("youtube");
    expect((await answer("PLbrokenMock")).status).toBe(502);
  });
});

describe("GET /api/song/:id", () => {
  test("answers with the song, or says it is not on YouTube", async () => {
    const song = video("Mock Song");
    const { app } = setup({ byId: { [song.videoId]: song } });
    expect(await (await app.request(`/api/song/${song.videoId}`)).json()).toEqual(song);
    const missing = await app.request("/api/song/mock_missin");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as LinkFailure).problem).toBe("no-song");
    expect((await app.request("/api/song/short")).status).toBe(400);
  });
});

describe("POST /api/import", () => {
  test("saves a new playlist that remembers its source, without liking the songs", async () => {
    const songs = [track("Mock Song One"), track("Mock Song Two")];
    const { app, post } = setup();
    const res = await post({ youtubePlaylistId: LIST, name: "Mock Road Trip", tracks: songs });
    expect(res.status).toBe(201);
    const saved = (await res.json()) as Playlist;
    expect(saved.name).toBe("Mock Road Trip");
    expect(saved.importedFrom?.youtubePlaylistId).toBe(LIST);
    expect(saved.tracks.map((t) => t.track)).toEqual(songs);

    const listed = (await (await app.request("/api/playlists")).json()) as PlaylistSummary[];
    expect(listed.map((p) => p.id)).toEqual([saved.id]);
    expect((await (await app.request("/api/likes")).json()) as SavedTrack[]).toEqual([]);
  });

  test("refuses a request without a readable playlist id, a name or songs", async () => {
    const { post } = setup();
    const good = { youtubePlaylistId: LIST, name: "Mock", tracks: [track("Mock Song")] };
    for (const body of [
      null,
      { ...good, youtubePlaylistId: "RDMM" },
      { ...good, youtubePlaylistId: 42 },
      { ...good, name: "   " },
      { ...good, name: "x".repeat(201) },
      { ...good, tracks: [] },
      { ...good, tracks: [{ title: "not a song" }] },
    ]) {
      expect((await post(body)).status).toBe(400);
    }
  });
});
