import {
  type LinkFailure,
  type LinkProblem,
  parseTrackId,
  parseVideoId,
  parseYoutubeLink,
  problemText,
  type VideoId,
  videoIdOf,
} from "@looptone/core";
import { type Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { type Catalog, LinkError } from "./catalog";
import type { Downloads } from "./downloads";
import { serveFile } from "./files";
import { previewImport } from "./importer";
import type { Library } from "./library";
import { libraryRoutes } from "./libraryRoutes";
import type { LocalFiles } from "./local";
import type { StreamKind, Streams } from "./streams";
import { requireToken } from "./token";

export type Deps = {
  catalog: Catalog;
  streams: Streams;
  library: Library;
  downloads: Downloads;
  local: LocalFiles;
  fetch?: typeof fetch;
  /** The secret key every request must carry (token.ts). Unset on desktop. */
  token?: string | undefined;
};

/** Response headers the browser needs to play and seek. */
const PASS_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges"];
/** At most this many songs warm up per prefetch call: the next 2, plus one spare. */
const MAX_PREFETCH = 3;

const LINK_STATUS: Record<LinkProblem, ContentfulStatusCode> = {
  mix: 400,
  liked: 400,
  "other-link": 400,
  private: 403,
  "no-playlist": 404,
  "no-song": 404,
  empty: 422,
  youtube: 502,
  offline: 502,
};

const linkFailure = (c: Context, problem: LinkProblem) =>
  c.json<LinkFailure>({ error: problemText(problem), problem }, LINK_STATUS[problem]);

export function createApp(deps: Deps) {
  const { catalog, streams, library, downloads, local, fetch: fetchFn = fetch } = deps;
  const app = new Hono();
  // First, so that it guards every route, those added after createApp included.
  app.use(requireToken(deps.token));

  app.onError((e, c) => {
    console.error(e);
    return c.json({ error: e.message }, 502);
  });

  app.route("/api", libraryRoutes({ library, downloads, local }));

  const videoParam = (raw: string): VideoId | null => parseVideoId(raw);

  app.get("/api/search", async (c) => {
    const q = c.req.query("q")?.trim();
    if (!q) return c.json({ error: "Missing q" }, 400);
    return c.json(await catalog.search(q));
  });

  app.get("/api/artist/:id", async (c) => c.json(await catalog.artist(c.req.param("id"))));
  app.get("/api/album/:id", async (c) => c.json(await catalog.album(c.req.param("id"))));

  app.get("/api/song/:id", async (c) => {
    const id = videoParam(c.req.param("id"));
    if (!id) return c.json({ error: "Bad video id" }, 400);
    const track = await catalog.song(id);
    return track ? c.json(track) : linkFailure(c, "no-song");
  });

  /** What importing a pasted playlist link would save. Saving is POST /api/import. */
  app.get("/api/import/preview", async (c) => {
    const link = parseYoutubeLink(c.req.query("url") ?? "");
    if (link?.kind !== "playlist")
      return linkFailure(
        c,
        link?.kind === "refused"
          ? link.reason
          : link?.kind === "song" && link.refused
            ? link.refused
            : "other-link",
      );
    try {
      return c.json(await previewImport(catalog, link.listId));
    } catch (e) {
      if (e instanceof LinkError) return linkFailure(c, e.problem);
      console.error(e);
      return linkFailure(c, "youtube");
    }
  });

  app.get("/api/up-next/:id", async (c) => {
    const id = videoParam(c.req.param("id"));
    if (!id) return c.json({ error: "Bad video id" }, 400);
    return c.json(await catalog.upNext(id));
  });

  /**
   * Get stream URLs ahead of time: for the next songs in the queue, or with `guess`, for songs the
   * user may play. Answers at once. Downloaded songs need none.
   */
  app.post("/api/prefetch", async (c) => {
    const body = await c.req.json<{ ids?: unknown; guess?: unknown }>().catch(() => null);
    const ids = (Array.isArray(body?.ids) ? body.ids : [])
      .flatMap((v) => (typeof v === "string" ? (parseVideoId(v) ?? []) : []))
      .filter((id) => !downloads.file(id))
      .slice(0, MAX_PREFETCH);
    for (const id of ids) {
      if (body?.guess === true) {
        streams.guess(id);
        continue;
      }
      streams.get(id).catch((e) => console.warn(`prefetch ${id}:`, e.message));
      streams.loudness(id);
    }
    return c.body(null, 202);
  });

  /** How loud YouTube measured a song, for volume normalization. */
  app.get("/api/loudness/:id", async (c) => {
    const id = videoParam(c.req.param("id"));
    if (!id) return c.json({ error: "Bad video id" }, 400);
    return c.json({ loudnessDb: await streams.loudness(id) });
  });

  /** A song's audio: its file when it is on this computer (downloaded or local), else from YouTube. */
  app.get("/stream/:id", async (c) => {
    const trackId = parseTrackId(c.req.param("id"));
    if (!trackId) return c.json({ error: "Bad track id" }, 400);
    const file = downloads.file(trackId) ?? local.file(trackId);
    const fromDisk = file && (await serveFile(file, c.req.header("range")));
    if (fromDisk) return fromDisk;
    const id = videoIdOf(trackId);
    if (!id) return c.json({ error: "This song's file is gone" }, 404);
    return fromYoutube(c, id, "audio");
  });

  /** A song's picture with no sound, for Now Playing's video. Always from YouTube. */
  app.get("/video/:id", async (c) => {
    const id = videoParam(c.req.param("id"));
    if (!id) return c.json({ error: "Bad video id" }, 400);
    return fromYoutube(c, id, "video");
  });

  /** Pass a YouTube stream through with the browser's Range. A refused URL is made again once. */
  async function fromYoutube(c: Context, id: VideoId, kind: StreamKind): Promise<Response> {
    const range = c.req.header("range") ?? "bytes=0-";
    const pull = (url: string) => fetchFn(url, { headers: { range }, signal: c.req.raw.signal });

    const { url } = await streams.get(id, kind);
    let upstream = await pull(url);
    if (upstream.status === 403 || upstream.status === 410) {
      streams.drop(id, url, kind);
      upstream = await pull((await streams.get(id, kind)).url);
    }
    if (!upstream.ok) return c.json({ error: `YouTube answered ${upstream.status}` }, 502);

    const headers = new Headers({ "cache-control": "no-store" });
    for (const name of PASS_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  return app;
}
