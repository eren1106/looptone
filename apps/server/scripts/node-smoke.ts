// Start the Node build of the server (dist/node/server.mjs, from `bun run build:node`) on a spare
// port with an empty data folder, check that it answers and keeps what it is given, then stop it.
// The Android app runs this build, so a Bun-only call that slips back in fails here.
// Run: bun run --cwd apps/server smoke:node
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = 4519;
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "looptone-smoke-"));
const server = spawn("node", [join(import.meta.dir, "../dist/node/server.mjs")], {
  env: { ...process.env, LOOPTONE_PORT: `${port}`, LOOPTONE_DATA_DIR: dataDir },
  stdio: ["ignore", "inherit", "inherit"],
});

async function check(): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`the server stopped (${server.exitCode})`);
    try {
      if ((await fetch(`${base}/api/about`)).ok) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) throw new Error("the server didn't answer within 15 s");
    await Bun.sleep(200);
  }
  const made = await fetch(`${base}/api/playlists`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Mock Playlist" }),
  });
  if (!made.ok) throw new Error(`making a playlist answered ${made.status}: ${await made.text()}`);
  const names = ((await (await fetch(`${base}/api/playlists`)).json()) as { name: string }[]).map(
    (p) => p.name,
  );
  if (!names.includes("Mock Playlist")) throw new Error(`playlists: ${JSON.stringify(names)}`);
}

try {
  await check();
  console.log("node smoke: the Node build answers and keeps a playlist");
} catch (e) {
  console.error(`node smoke failed: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  if (server.exitCode === null && server.signalCode === null) {
    const closed = new Promise((resolve) => server.once("close", resolve));
    server.kill();
    await closed;
  }
  rmSync(dataDir, { recursive: true, force: true });
}
