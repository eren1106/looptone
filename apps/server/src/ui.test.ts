import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { serveUi } from "./ui";

const dir = mkdtempSync(join(tmpdir(), "looptone-ui-"));
mkdirSync(join(dir, "assets"));
writeFileSync(join(dir, "index.html"), "<p>app</p>");
writeFileSync(join(dir, "assets", "app.js"), "run()");
writeFileSync(join(tmpdir(), "looptone-secret.txt"), "secret");
afterAll(() => rmSync(dir, { recursive: true }));

const app = new Hono();
app.get("/api/ping", (c) => c.text("pong"));
serveUi(app, dir);

test("serves built files and index.html for screens", async () => {
  expect(await (await app.request("/assets/app.js")).text()).toBe("run()");
  expect(await (await app.request("/")).text()).toBe("<p>app</p>");
  expect(await (await app.request("/playlist/abc")).text()).toBe("<p>app</p>");
});

test("lets the page and its workers use threads", async () => {
  for (const path of ["/", "/assets/app.js"]) {
    const { headers } = await app.request(path);
    expect(headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(headers.get("cross-origin-embedder-policy")).toBe("credentialless");
  }
});

test("leaves API routes alone and answers unknown API paths with 404", async () => {
  expect(await (await app.request("/api/ping")).text()).toBe("pong");
  expect((await app.request("/api/nothing")).status).toBe(404);
});

test("never serves files outside the UI folder", async () => {
  const res = await app.request("/%2e%2e/looptone-secret.txt");
  expect(await res.text()).toBe("<p>app</p>");
});
