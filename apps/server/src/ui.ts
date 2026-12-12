import { resolve, sep } from "node:path";
import type { Hono } from "hono";
import { staticFile } from "./files";

/**
 * Serve the UI build from `dir` on every path that is not an API or stream route. Unknown paths
 * get index.html, so a reload on any screen works. The desktop window and the web mode both load
 * the UI from here, so the page and /stream share one origin (Phase 0, spikes 1 and 2).
 */
export function serveUi(app: Hono, dir: string): void {
  const root = resolve(dir);
  app.get("*", async (c) => {
    const path = decodeURIComponent(new URL(c.req.url).pathname);
    if (["/api/", "/stream/", "/video/"].some((route) => path.startsWith(route)))
      return c.notFound();
    const file = resolve(root, `.${path}`);
    if (file.startsWith(root + sep)) {
      const asset = await staticFile(file);
      if (asset) return asset;
    }
    return (await staticFile(resolve(root, "index.html"))) ?? c.notFound();
  });
}
