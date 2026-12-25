// The library API. This is the boundary: every path parameter and body is parsed here, and the
// storage below trusts its types.
import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  isLocalId,
  type PlaylistId,
  type PlayReport,
  parseListId,
  parseLocalId,
  parseTrack,
  parseTrackId,
  type Track,
  type TrackId,
} from "@looptone/core";
import { type Context, Hono } from "hono";
import type { Downloads } from "./downloads";
import type { Edit, Library } from "./library";
import type { LocalFiles } from "./local";
import { reveal as openFileManager, type Reveal } from "./reveal";
import { isSongList } from "./songOrder";

const MAX_NAME = 200;
const MAX_TRACKS = 1000;
/** YouTube's own limit for one playlist. */
const MAX_IMPORT = 5000;
const MAX_PAGE = 200;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PLAY_ID = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_FOLDERS = 20;
/** Picture types a cover is served as. A tag can claim any type; only these reach the browser. */
const COVER_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp"]);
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

/**
 * Music folders from the UI: full paths of folders that exist on this computer, each once.
 * A string is what to tell the user about the first one that is not.
 */
async function parseFolders(v: unknown): Promise<string[] | string> {
  if (!Array.isArray(v) || v.length > MAX_FOLDERS) return `Add up to ${MAX_FOLDERS} folders.`;
  const folders: string[] = [];
  for (const item of v) {
    const raw = typeof item === "string" ? item.trim() : "";
    if (!raw || raw.length > 1000 || !isAbsolute(raw))
      return `"${raw.slice(0, 100)}" isn't a full path. Start it from the drive or the root, such as C:\\Songs or /home/you/Songs.`;
    const folder = resolve(raw);
    const info = await stat(folder).catch(() => null);
    if (!info?.isDirectory())
      return `There is no folder at ${folder} on the computer that runs Looptone.`;
    if (!folders.some((f) => f.toLowerCase() === folder.toLowerCase())) folders.push(folder);
  }
  return folders;
}

const body = (c: Context): Promise<unknown> => c.req.json().catch(() => null);
const bad = (c: Context, what: string) => c.json({ error: `Bad ${what}` }, 400);

const playlistParam = (c: Context): PlaylistId | null => {
  const id = c.req.param("id");
  return id && PLAYLIST_ID.test(id) ? (id as PlaylistId) : null;
};

const trackParam = (c: Context): TrackId | null => parseTrackId(c.req.param("id") ?? "");

const answer = (c: Context, edit: Edit) => {
  if (edit.ok) return c.json(edit.playlist);
  return edit.error === "not-found"
    ? c.json({ error: "No such playlist" }, 404)
    : c.json({ error: "The playlist changed. Reload it and try again." }, 409);
};

type Stores = {
  library: Library;
  downloads: Downloads;
  local: LocalFiles;
  /** Opens the file manager. Tests pass their own, so that no window opens. */
  reveal?: Reveal;
};

const logScanError = (e: unknown) => console.error("music folder scan failed:", e);

export function libraryRoutes({
  library,
  downloads,
  local,
  reveal = openFileManager,
}: Stores): Hono {
  const api = new Hono();

  api.get("/likes", (c) => c.json(library.likes()));

  api.put("/likes/:id", async (c) => {
    const trackId = trackParam(c);
    const input = await body(c);
    const track = isRecord(input) ? parseTrack(input.track) : null;
    if (!trackId || !track || track.id !== trackId) return bad(c, "song");
    const likedAt =
      isRecord(input) && input.likedAt !== undefined ? parseCount(input.likedAt) : undefined;
    if (likedAt === null) return bad(c, "likedAt");
    return c.json(library.like(track, likedAt));
  });

  api.delete("/likes/:id", (c) => {
    const trackId = trackParam(c);
    if (!trackId) return bad(c, "track id");
    library.unlike(trackId);
    return c.body(null, 204);
  });

  /** Move a song in Liked songs, Downloaded or Local files. */
  api.patch("/lists/:list/:id", async (c) => {
    const list = c.req.param("list");
    const trackId = trackParam(c);
    const input = await body(c);
    if (!isSongList(list)) return bad(c, "list");
    if (!trackId) return bad(c, "track id");
    if (!isRecord(input)) return bad(c, "body");
    const above = typeof input.above === "string" ? parseTrackId(input.above) : null;
    if (above === null && input.above !== null) return bad(c, "above");
    const move = library.order.move(list, trackId, above);
    if (move === "not-found") return c.json({ error: "This song isn't in the list" }, 404);
    if (move === "conflict")
      return c.json({ error: "The list changed. Reload it and try again." }, 409);
    return c.body(null, 204);
  });

  /** "Not for me" on a suggestion. DELETE takes it back. */
  api.put("/dislikes/:id", async (c) => {
    const trackId = trackParam(c);
    const input = await body(c);
    const track = isRecord(input) ? parseTrack(input.track) : null;
    if (!trackId || !track || track.id !== trackId) return bad(c, "song");
    library.dislike(track);
    return c.body(null, 204);
  });

  api.delete("/dislikes/:id", (c) => {
    const trackId = trackParam(c);
    if (!trackId) return bad(c, "track id");
    library.undislike(trackId);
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
    const trackId = parseTrackId(c.req.query("trackId") ?? "");
    if (!id) return bad(c, "playlist id");
    if (position === null) return bad(c, "position");
    if (!trackId) return bad(c, "track id");
    return answer(c, library.removeTrack(id, position, trackId));
  });

  api.patch("/playlists/:id/tracks/:position", async (c) => {
    const id = playlistParam(c);
    const from = parseIndex(c.req.param("position"));
    const input = await body(c);
    const to = isRecord(input) ? parseCount(input.to) : null;
    const trackId =
      isRecord(input) && typeof input.trackId === "string" ? parseTrackId(input.trackId) : null;
    if (!id) return bad(c, "playlist id");
    if (from === null || to === null) return bad(c, "position");
    if (!trackId) return bad(c, "track id");
    return answer(c, library.moveTrack(id, from, to, trackId));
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

  api.get("/downloads", (c) => c.json(downloads.list()));

  /** Queue songs to download. Answers with the whole list, so the screen shows them queued at once. */
  api.post("/downloads", async (c) => {
    const input = await body(c);
    const tracks = isRecord(input) ? parseTracks(input.tracks, MAX_IMPORT) : null;
    if (!tracks || tracks.length === 0) return bad(c, "songs");
    if (tracks.some((t) => isLocalId(t.id)))
      return c.json({ error: "Local files are on this computer already" }, 400);
    downloads.request(tracks, isRecord(input) && input.undo === true);
    return c.json(downloads.list(), 202);
  });

  api.delete("/downloads/:id", (c) => {
    const trackId = trackParam(c);
    if (!trackId) return bad(c, "track id");
    downloads.remove(trackId);
    return c.body(null, 204);
  });

  /** Open the file manager at a song's file: a download, or a song from the music folders. */
  api.post("/files/:id/reveal", async (c) => {
    // A JSON body makes a page from another site ask the server first, which it never allows: so
    // no website can open windows on this computer.
    if (!(c.req.header("content-type") ?? "").startsWith("application/json"))
      return c.json({ error: "Send a JSON body" }, 415);
    const trackId = trackParam(c);
    if (!trackId) return bad(c, "track id");
    const file = downloads.file(trackId) ?? local.file(trackId);
    const found = file && (await stat(file).catch(() => null))?.isFile();
    if (!file || !found) return c.json({ error: "This song's file is gone" }, 404);
    reveal(file);
    return c.body(null, 204);
  });

  api.get("/local", (c) => c.json(local.state()));

  /** Save the music folders. The scan runs on; GET /api/local shows how it goes. */
  api.put("/local/folders", async (c) => {
    const input = await body(c);
    const folders = await parseFolders(isRecord(input) ? input.folders : null);
    if (typeof folders === "string") return c.json({ error: folders }, 400);
    local.setFolders(folders).catch(logScanError);
    return c.json(local.state(), 202);
  });

  api.post("/local/scan", (c) => {
    local.scan().catch(logScanError);
    return c.json(local.state(), 202);
  });

  api.get("/local/:id/cover", async (c) => {
    const id = parseLocalId(c.req.param("id"));
    if (!id) return bad(c, "track id");
    const picture = await local.cover(id);
    if (!picture) return c.json({ error: "This song has no cover" }, 404);
    const type = picture.format
      .toLowerCase()
      .replace(/^(?!image\/)/, "image/")
      .replace("jpg", "jpeg");
    return new Response(picture.data, {
      headers: {
        "content-type": COVER_TYPES.has(type) ? type : "image/jpeg",
        "x-content-type-options": "nosniff",
        // The URL changes with the file, so a cover never changes under one URL.
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  });

  api.get("/recent", (c) => {
    const limit = parseIndex(c.req.query("limit") ?? "20");
    if (limit === null || limit < 1 || limit > MAX_PAGE) return bad(c, "limit");
    return c.json(library.recent(limit));
  });

  return api;
}
