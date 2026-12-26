import { resolve, sep } from "node:path";
import type { Hono } from "hono";
import { staticFile } from "./files";

/**
 * With these a browser lets the page's threads share memory, which karaoke needs to be quick on the
 * processor. "credentialless" still lets it show pictures from other sites.
 */
const ISOLATED = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "credentialless",
};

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
    const answer =
      (file.startsWith(root + sep) && (await staticFile(file))) ||
      (await staticFile(resolve(root, "index.html")));
    if (!answer) return c.notFound();
    for (const [name, value] of Object.entries(ISOLATED)) answer.headers.set(name, value);
    return answer;
  });
}
