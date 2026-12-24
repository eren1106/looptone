import { afterEach, describe, expect, test } from "bun:test";
import type {
  HistoryPage,
  LastPlay,
  Playlist,
  PlaylistSummary,
  PlayReport,
  SavedTrack,
  Track,
  VideoId,
} from "@looptone/core";
import { createApp } from "./app";
import type { Catalog } from "./catalog";
import { createStreams } from "./streams";
import { memoryLibrary, removeTemps } from "./testing";

afterEach(removeTemps);
const song = (n: number): Track => ({
  id: `video_${String(n).padStart(5, "0")}` as VideoId,
  title: `Mock Song ${n}`,
  artists: [{ id: `UC${n}`, name: `Mock Artist ${n}` }],
  durationMs: n * 1000,
  artworkUrl: `https://example.test/${n}.jpg`,
  kind: "official-audio",
});

function setup() {
  const app = createApp({
    catalog: {} as Catalog,
    streams: createStreams([]),
    ...memoryLibrary(),
  });
  const call = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      ...(body === undefined
        ? {}
        : {
            body: typeof body === "string" ? body : JSON.stringify(body),
            headers: { "content-type": "application/json" },
          }),
    });
  const json = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await call(method, path, body);
    if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}`);
    return (await res.json()) as T;
  };
  return { call, json };
}

const create = (json: ReturnType<typeof setup>["json"], tracks: Track[] = [], name = "Mix") =>
  json<Playlist>("POST", "/api/playlists", { name, tracks });

describe("likes", () => {
  test("liking, listing and unliking a song", async () => {
    const { call, json } = setup();
    const liked = await json<SavedTrack>("PUT", `/api/likes/${song(1).id}`, {
      track: song(1),
    });
    expect(liked.track).toEqual(song(1));
    expect((await json<SavedTrack[]>("GET", "/api/likes")).map((l) => l.track)).toEqual([song(1)]);
    expect((await call("DELETE", `/api/likes/${song(1).id}`)).status).toBe(204);
    expect(await json<SavedTrack[]>("GET", "/api/likes")).toEqual([]);
  });

  test("an undo can restore the date a song was liked", async () => {
    const { json } = setup();
    const liked = await json<SavedTrack>("PUT", `/api/likes/${song(1).id}`, {
      track: song(1),
      likedAt: 1234,
    });
    expect(liked.addedAt).toBe(1234);
  });

  test("a like is refused when the body is not a song or names another song", async () => {
    const { call } = setup();
    const path = `/api/likes/${song(1).id}`;
    expect((await call("PUT", path, { track: song(2) })).status).toBe(400);
    expect((await call("PUT", path, { track: { ...song(1), kind: "remix" } })).status).toBe(400);
    expect((await call("PUT", path, { track: song(1), likedAt: -1 })).status).toBe(400);
    expect((await call("PUT", path, "not json")).status).toBe(400);
    expect((await call("PUT", "/api/likes/bad", { track: song(1) })).status).toBe(400);
    expect((await call("DELETE", "/api/likes/bad")).status).toBe(400);
  });
});

describe("moving songs in Liked songs, Downloaded and Local files", () => {
  test("a liked song moves above the one named, or last", async () => {
    const { call, json } = setup();
    for (const n of [1, 2, 3]) await json("PUT", `/api/likes/${song(n).id}`, { track: song(n) });
    const order = async () =>
      (await json<SavedTrack[]>("GET", "/api/likes")).map((l) => l.track.title);
    const [top, middle, bottom] = (await json<SavedTrack[]>("GET", "/api/likes")).map(
      (l) => l.track,
    ) as [Track, Track, Track];
    const move = (track: Track, above: Track | null) =>
      call("PATCH", `/api/lists/liked/${track.id}`, { above: above?.id ?? null });
    expect((await move(bottom, top)).status).toBe(204);
    expect(await order()).toEqual([bottom.title, top.title, middle.title]);
    expect((await move(bottom, null)).status).toBe(204);
    expect(await order()).toEqual([top.title, middle.title, bottom.title]);
  });

  test("a move is refused when it is malformed or names a song outside the list", async () => {
    const { call, json } = setup();
    await json("PUT", `/api/likes/${song(1).id}`, { track: song(1) });
    const path = `/api/lists/liked/${song(1).id}`;
    expect((await call("PATCH", path, {})).status).toBe(400);
    expect((await call("PATCH", path, { above: 3 })).status).toBe(400);
    expect((await call("PATCH", path, { above: "bad" })).status).toBe(400);
    expect((await call("PATCH", "/api/lists/liked/bad", { above: null })).status).toBe(400);
    expect((await call("PATCH", `/api/lists/mixes/${song(1).id}`, { above: null })).status).toBe(
      400,
    );
    expect((await call("PATCH", path, { above: song(2).id })).status).toBe(409);
    expect((await call("PATCH", `/api/lists/local/${song(1).id}`, { above: null })).status).toBe(
      404,
    );
  });
});

describe("playlists", () => {
  test("creating with no body gives a default name; the list shows counts and covers", async () => {
    const { call, json } = setup();
    const res = await call("POST", "/api/playlists");
    expect(res.status).toBe(201);
    expect(((await res.json()) as Playlist).name).toBe("My playlist #1");
    await create(json, [song(1), song(2)], "Road trip");
    const [newest] = await json<PlaylistSummary[]>("GET", "/api/playlists");
    expect(newest).toMatchObject({
      name: "Road trip",
      trackIds: [song(1).id, song(2).id],
      durationMs: 3000,
      covers: [song(1).artworkUrl, song(2).artworkUrl],
    });
  });

  test("a playlist is fetched with its songs in order", async () => {
    const { json } = setup();
    const { id } = await create(json, [song(2), song(1)]);
    const playlist = await json<Playlist>("GET", `/api/playlists/${id}`);
    expect(playlist.tracks.map((t) => t.track)).toEqual([song(2), song(1)]);
  });

  test("creating refuses a bad name or a bad song", async () => {
    const { call } = setup();
    expect((await call("POST", "/api/playlists", { name: 7 })).status).toBe(400);
    expect((await call("POST", "/api/playlists", { name: "x".repeat(201) })).status).toBe(400);
    expect((await call("POST", "/api/playlists", { tracks: [{ id: "bad" }] })).status).toBe(400);
    expect((await call("POST", "/api/playlists", [])).status).toBe(400);
  });

  test("renaming trims the name and refuses a blank one", async () => {
    const { call, json } = setup();
    const { id } = await create(json);
    const renamed = await json<Playlist>("PATCH", `/api/playlists/${id}`, { name: "  Focus  " });
    expect(renamed.name).toBe("Focus");
    expect((await call("PATCH", `/api/playlists/${id}`, { name: "   " })).status).toBe(400);
    expect((await call("PATCH", "/api/playlists/missing", { name: "x" })).status).toBe(404);
  });

  test("deleting answers 204, also for a playlist already gone", async () => {
    const { call, json } = setup();
    const { id } = await create(json);
    expect((await call("DELETE", `/api/playlists/${id}`)).status).toBe(204);
    expect((await call("DELETE", `/api/playlists/${id}`)).status).toBe(204);
    expect((await call("GET", `/api/playlists/${id}`)).status).toBe(404);
  });

  test("adding songs appends, skips repeats, and inserts at a position", async () => {
    const { call, json } = setup();
    const { id } = await create(json, [song(1)]);
    const path = `/api/playlists/${id}/tracks`;
    const added = await json<Playlist>("POST", path, { tracks: [song(1), song(3)] });
    expect(added.trackIds).toEqual([song(1).id, song(3).id]);
    const inserted = await json<Playlist>("POST", path, {
      tracks: [song(2)],
      position: 1,
      addedAt: 99,
    });
    expect(inserted.trackIds).toEqual([song(1).id, song(2).id, song(3).id]);
    expect(inserted.tracks[1]?.addedAt).toBe(99);
    expect((await call("POST", path, { tracks: [song(4)], position: -1 })).status).toBe(400);
    expect((await call("POST", path, { tracks: "x" })).status).toBe(400);
    expect((await call("POST", "/api/playlists/missing/tracks", { tracks: [] })).status).toBe(404);
  });

  test("removing a song needs the song's id and answers 409 when the playlist changed", async () => {
    const { call, json } = setup();
    const { id } = await create(json, [song(1), song(2)]);
    const base = `/api/playlists/${id}/tracks`;
    expect((await call("DELETE", `${base}/0?trackId=${song(2).id}`)).status).toBe(409);
    expect((await call("DELETE", `${base}/0`)).status).toBe(400);
    expect((await call("DELETE", `${base}/x?trackId=${song(1).id}`)).status).toBe(400);
    const left = await json<Playlist>("DELETE", `${base}/0?trackId=${song(1).id}`);
    expect(left.trackIds).toEqual([song(2).id]);
  });

  test("moving a song needs the song's id and answers 409 when the playlist changed", async () => {
    const { call, json } = setup();
    const { id } = await create(json, [song(1), song(2), song(3)]);
    const path = `/api/playlists/${id}/tracks/0`;
    expect((await call("PATCH", path, { to: 2, trackId: song(2).id })).status).toBe(409);
    expect((await call("PATCH", path, { to: 9, trackId: song(1).id })).status).toBe(409);
    expect((await call("PATCH", path, { to: 1.5, trackId: song(1).id })).status).toBe(400);
    const moved = await json<Playlist>("PATCH", path, { to: 2, trackId: song(1).id });
    expect(moved.trackIds).toEqual([song(2).id, song(3).id, song(1).id]);
  });
});

describe("plays", () => {
  const report = (n: number, playedAt: number, patch: Partial<PlayReport> = {}): PlayReport => ({
    track: song(n),
    playedAt,
    msListened: 5000,
    positionMs: 5000,
    ended: false,
    ...patch,
  });

  test("a listen reported twice is one play; the last report sets the resume position", async () => {
    const { call, json } = setup();
    expect(await json<LastPlay | null>("GET", "/api/plays/last")).toBeNull();
    expect((await call("PUT", "/api/plays/play-0001", report(1, 100))).status).toBe(204);
    await call(
      "PUT",
      "/api/plays/play-0001",
      report(1, 100, { positionMs: 9000, msListened: 9000 }),
    );
    const history = await json<HistoryPage>("GET", "/api/history");
    expect(history.entries.map((e) => [e.id, e.msListened])).toEqual([["play-0001", 9000]]);
    expect(await json<LastPlay>("GET", "/api/plays/last")).toEqual({
      track: song(1),
      playedAt: 100,
      positionMs: 9000,
    });
  });

  test("history pages newest first, and recently played lists each song once", async () => {
    const { call, json } = setup();
    for (const [i, n] of [1, 2, 1].entries())
      await call("PUT", `/api/plays/play-000${i}`, report(n, (i + 1) * 1_700_000_000_000));
    const first = await json<HistoryPage>("GET", "/api/history?limit=2");
    expect(first.entries.map((e) => e.track.id)).toEqual([song(1).id, song(2).id]);
    const rest = await json<HistoryPage>("GET", `/api/history?limit=2&before=${first.next}`);
    expect(rest.entries.map((e) => e.id)).toEqual(["play-0000"]);
    expect(rest.next).toBeNull();
    const recent = await json<Track[]>("GET", "/api/recent?limit=6");
    expect(recent.map((t) => t.id)).toEqual([song(1).id, song(2).id]);
  });

  test("a bad play id, report or page is refused", async () => {
    const { call } = setup();
    expect((await call("PUT", "/api/plays/x", report(1, 1))).status).toBe(400);
    expect(
      (await call("PUT", "/api/plays/play-0001", { ...report(1, 1), ended: "yes" })).status,
    ).toBe(400);
    expect(
      (await call("PUT", "/api/plays/play-0001", { ...report(1, 1), msListened: -5 })).status,
    ).toBe(400);
    expect((await call("GET", "/api/history?limit=0")).status).toBe(400);
    expect((await call("GET", "/api/history?before=soon")).status).toBe(400);
    expect((await call("GET", "/api/recent?limit=1000")).status).toBe(400);
  });
});
