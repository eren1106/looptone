import { parseVideoId, type VideoId } from "@looptone/core";
import { Hono } from "hono";
import type { Catalog } from "./catalog";
import type { Library } from "./library";
import { libraryRoutes } from "./libraryRoutes";
import type { Streams } from "./streams";

export type Deps = { catalog: Catalog; streams: Streams; library: Library; fetch?: typeof fetch };

/** Response headers the browser needs to play and seek. */
const PASS_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges"];
/** At most this many songs warm up per prefetch call: the next 2, plus one spare. */
const MAX_PREFETCH = 3;

export function createApp({ catalog, streams, library, fetch: fetchFn = fetch }: Deps) {
  const app = new Hono();

  app.onError((e, c) => {
    console.error(e);
    return c.json({ error: e.message }, 502);
  });

  app.route("/api", libraryRoutes(library));

  const videoParam = (raw: string): VideoId | null => parseVideoId(raw);

  app.get("/api/search", async (c) => {
    const q = c.req.query("q")?.trim();
    if (!q) return c.json({ error: "Missing q" }, 400);
    return c.json(await catalog.search(q));
  });

  app.get("/api/artist/:id", async (c) => c.json(await catalog.artist(c.req.param("id"))));
  app.get("/api/album/:id", async (c) => c.json(await catalog.album(c.req.param("id"))));
  app.get("/api/charts", async (c) => c.json(await catalog.charts()));

  app.get("/api/up-next/:id", async (c) => {
    const id = videoParam(c.req.param("id"));
    if (!id) return c.json({ error: "Bad video id" }, 400);
    return c.json(await catalog.upNext(id));
  });

  /** Get stream URLs for the next songs ahead of time. Answers at once. */
  app.post("/api/prefetch", async (c) => {
    const body = await c.req.json<{ ids?: unknown }>().catch(() => ({ ids: undefined }));
    const ids = (Array.isArray(body.ids) ? body.ids : [])
      .flatMap((v) => (typeof v === "string" ? (parseVideoId(v) ?? []) : []))
      .slice(0, MAX_PREFETCH);
    for (const id of ids) streams.get(id).catch((e) => console.warn(`prefetch ${id}:`, e.message));
    return c.body(null, 202);
  });

  app.get("/stream/:id", async (c) => {
    const id = videoParam(c.req.param("id"));
    if (!id) return c.json({ error: "Bad video id" }, 400);
    const range = c.req.header("range") ?? "bytes=0-";

    const pull = async () =>
      fetchFn((await streams.get(id)).url, { headers: { range }, signal: c.req.raw.signal });

    let upstream = await pull();
    if (upstream.status === 403 || upstream.status === 410) {
      streams.drop(id);
      upstream = await pull();
    }
    if (!upstream.ok) return c.json({ error: `YouTube answered ${upstream.status}` }, 502);

    const headers = new Headers({ "cache-control": "no-store" });
    for (const name of PASS_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  });

  return app;
}
