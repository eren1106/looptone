// The library API. This is the boundary: every path parameter and body is parsed here, and the
// storage below trusts its types.
import {
  type PlaylistId,
  type PlayReport,
  parseListId,
  parseTrack,
  parseVideoId,
  type Track,
  type VideoId,
} from "@looptone/core";
import { type Context, Hono } from "hono";
import type { Edit, Library } from "./library";

const MAX_NAME = 200;
const MAX_TRACKS = 1000;
/** YouTube's own limit for one playlist. */
const MAX_IMPORT = 5000;
const MAX_PAGE = 200;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PLAY_ID = /^[A-Za-z0-9_-]{8,64}$/;
const INDEX = /^\d{1,15}$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const parseName = (v: unknown): string | null => {
  const name = typeof v === "string" ? v.trim() : "";
  return name && name.length <= MAX_NAME ? name : null;
};

/** A non-negative whole number from JSON. */
const parseCount = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

/** A non-negative whole number from a path or query string. */
const parseIndex = (s: string | undefined): number | null =>
  s !== undefined && INDEX.test(s) ? Number(s) : null;

const parseTracks = (v: unknown, max = MAX_TRACKS): Track[] | null => {
  if (!Array.isArray(v) || v.length > max) return null;
  const tracks = v.map(parseTrack);
  return tracks.every((t) => t !== null) ? (tracks as Track[]) : null;
};

const parsePlayReport = (v: unknown): PlayReport | null => {
  if (!isRecord(v)) return null;
  const track = parseTrack(v.track);
  const playedAt = parseCount(v.playedAt);
  const msListened = parseCount(v.msListened);
  const positionMs = parseCount(v.positionMs);
  if (!track || playedAt === null || msListened === null || positionMs === null) return null;
  if (typeof v.ended !== "boolean") return null;
  return { track, playedAt, msListened, positionMs, ended: v.ended };
};

const body = (c: Context): Promise<unknown> => c.req.json().catch(() => null);
const bad = (c: Context, what: string) => c.json({ error: `Bad ${what}` }, 400);

const playlistParam = (c: Context): PlaylistId | null => {
  const id = c.req.param("id");
  return id && PLAYLIST_ID.test(id) ? (id as PlaylistId) : null;
};

const videoParam = (c: Context): VideoId | null => parseVideoId(c.req.param("id") ?? "");

const answer = (c: Context, edit: Edit) => {
  if (edit.ok) return c.json(edit.playlist);
  return edit.error === "not-found"
    ? c.json({ error: "No such playlist" }, 404)
    : c.json({ error: "The playlist changed. Reload it and try again." }, 409);
};

export function libraryRoutes(library: Library): Hono {
  const api = new Hono();

  api.get("/likes", (c) => c.json(library.likes()));

  api.put("/likes/:id", async (c) => {
    const videoId = videoParam(c);
    const input = await body(c);
    const track = isRecord(input) ? parseTrack(input.track) : null;
    if (!videoId || !track || track.videoId !== videoId) return bad(c, "song");
    const likedAt =
      isRecord(input) && input.likedAt !== undefined ? parseCount(input.likedAt) : undefined;
    if (likedAt === null) return bad(c, "likedAt");
    return c.json(library.like(track, likedAt));
  });

  api.delete("/likes/:id", (c) => {
    const videoId = videoParam(c);
    if (!videoId) return bad(c, "video id");
    library.unlike(videoId);
    return c.body(null, 204);
  });

  api.get("/playlists", (c) => c.json(library.playlists()));

  api.post("/playlists", async (c) => {
    const input = (await body(c)) ?? {};
    if (!isRecord(input)) return bad(c, "playlist");
    const name = input.name === undefined || input.name === "" ? undefined : parseName(input.name);
    const tracks = input.tracks === undefined ? [] : parseTracks(input.tracks);
    if (name === null) return bad(c, "name");
    if (!tracks) return bad(c, "songs");
    return c.json(library.createPlaylist({ ...(name ? { name } : {}), tracks }), 201);
  });

  /** Save an import preview's songs as a new playlist. GET /api/import/preview makes the preview. */
  api.post("/import", async (c) => {
    const input = await body(c);
    if (!isRecord(input)) return bad(c, "import");
    const youtubePlaylistId =
      typeof input.youtubePlaylistId === "string" ? parseListId(input.youtubePlaylistId) : null;
    const name = parseName(input.name);
    const tracks = parseTracks(input.tracks, MAX_IMPORT);
    if (!youtubePlaylistId) return bad(c, "playlist id");
    if (!name) return bad(c, "name");
    if (!tracks || tracks.length === 0) return bad(c, "songs");
    return c.json(library.importPlaylist({ name, tracks, youtubePlaylistId }), 201);
  });

  api.get("/playlists/:id", (c) => {
    const id = playlistParam(c);
    const playlist = id && library.playlist(id);
    return playlist ? c.json(playlist) : c.json({ error: "No such playlist" }, 404);
  });

  api.patch("/playlists/:id", async (c) => {
    const id = playlistParam(c);
    const input = await body(c);
    const name = isRecord(input) ? parseName(input.name) : null;
    if (!id) return bad(c, "playlist id");
    if (!name) return bad(c, "name");
    return answer(c, library.renamePlaylist(id, name));
  });

  api.delete("/playlists/:id", (c) => {
    const id = playlistParam(c);
    if (!id) return bad(c, "playlist id");
    library.deletePlaylist(id);
    return c.body(null, 204);
  });

  api.post("/playlists/:id/tracks", async (c) => {
    const id = playlistParam(c);
    const input = await body(c);
    if (!id) return bad(c, "playlist id");
    if (!isRecord(input)) return bad(c, "body");
    const tracks = parseTracks(input.tracks);
    const position = input.position === undefined ? undefined : parseCount(input.position);
    const addedAt = input.addedAt === undefined ? undefined : parseCount(input.addedAt);
    if (!tracks) return bad(c, "songs");
    if (position === null) return bad(c, "position");
    if (addedAt === null) return bad(c, "addedAt");
    return answer(c, library.addTracks(id, tracks, position, addedAt));
  });

  api.delete("/playlists/:id/tracks/:position", (c) => {
    const id = playlistParam(c);
    const position = parseIndex(c.req.param("position"));
    const videoId = parseVideoId(c.req.query("videoId") ?? "");
    if (!id) return bad(c, "playlist id");
    if (position === null) return bad(c, "position");
    if (!videoId) return bad(c, "video id");
    return answer(c, library.removeTrack(id, position, videoId));
  });

  api.patch("/playlists/:id/tracks/:position", async (c) => {
    const id = playlistParam(c);
    const from = parseIndex(c.req.param("position"));
    const input = await body(c);
    const to = isRecord(input) ? parseCount(input.to) : null;
    const videoId =
      isRecord(input) && typeof input.videoId === "string" ? parseVideoId(input.videoId) : null;
    if (!id) return bad(c, "playlist id");
    if (from === null || to === null) return bad(c, "position");
    if (!videoId) return bad(c, "video id");
    return answer(c, library.moveTrack(id, from, to, videoId));
  });

  api.put("/plays/:id", async (c) => {
    const id = c.req.param("id");
    const report = parsePlayReport(await body(c));
    if (!PLAY_ID.test(id)) return bad(c, "play id");
    if (!report) return bad(c, "play");
    library.recordPlay(id, report);
    return c.body(null, 204);
  });

  api.get("/plays/last", (c) => c.json(library.lastPlay()));

  api.get("/history", (c) => {
    const limit = parseIndex(c.req.query("limit") ?? "50");
    const beforeRaw = c.req.query("before");
    const before = beforeRaw === undefined ? undefined : parseIndex(beforeRaw);
    if (limit === null || limit < 1 || limit > MAX_PAGE) return bad(c, "limit");
    if (before === null) return bad(c, "before");
    return c.json(library.history(limit, before));
  });

  api.get("/recent", (c) => {
    const limit = parseIndex(c.req.query("limit") ?? "20");
    if (limit === null || limit < 1 || limit > MAX_PAGE) return bad(c, "limit");
    return c.json(library.recent(limit));
  });

  return api;
}
