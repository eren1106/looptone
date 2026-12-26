// Look at every screen of the app and at the landing site in Orca's browser, at random window
// sizes, for the layout bugs that have come up before. Then use the app the ways that have broken:
// see page.ts. Needs Orca running:
//   bun run --cwd apps/ui checks [seed]
import { mkdtempSync, rmSync } from "node:fs";
import { cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PlaylistSummary } from "@looptone/core";
import type { Found, Job, Report, Size } from "./page";

const PORT = 4518;
/** Random sizes per screen, besides the usual ones. */
const LOOKS = 30;
/** And for the landing site, one long page that takes longer to lay out. */
const SITE_LOOKS = 8;
const USUAL: Size[] = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 844, height: 390 },
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
];

const seed = Number(process.argv[2] ?? Date.now() % 1_000_000);
let state = seed;
/** mulberry32: the same seed gives the same sizes. */
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}
const between = (low: number, high: number) => Math.round(low + random() * (high - low));
const sizes = (random = LOOKS): Size[] => [
  ...USUAL,
  ...Array.from({ length: random }, () => ({
    width: between(320, 1600),
    height: between(480, 1100),
  })),
];

async function orca<T>(...args: string[]): Promise<T> {
  const proc = Bun.spawn(["orca", ...args, "--json"], { stdout: "pipe", stderr: "pipe" });
  const answer = JSON.parse(await new Response(proc.stdout).text());
  if (!answer.ok) throw new Error(`orca ${args[0]}: ${JSON.stringify(answer.error)}`);
  return answer.result;
}

const dir = mkdtempSync(join(tmpdir(), "looptone-checks-"));
const uiDir = join(dir, "ui");
const folderOf = (project: string) => fileURLToPath(new URL(`../../${project}`, import.meta.url));
async function build(project: string, ...command: string[]): Promise<void> {
  const proc = Bun.spawn(command, { cwd: folderOf(project), stdout: "pipe", stderr: "pipe" });
  const said = await Promise.all([proc.stdout, proc.stderr].map((out) => new Response(out).text()));
  if ((await proc.exited) !== 0) throw new Error(`Building ${project} failed:\n${said.join("")}`);
}
/** The real server with a made-up library: apps/native/server/src/mock.rs. */
const MOCK = ["--features", "mock", "--example", "mock"];
await Promise.all([
  build("ui", "bunx", "vite", "build", "--outDir", uiDir, "--emptyOutDir"),
  build("site", "bunx", "astro", "build", "--base", "/site", "--outDir", join(dir, "site")),
  build("native/server", "cargo", "build", ...MOCK),
]);
await cp(join(dir, "site"), join(uiDir, "site"), { recursive: true });
const bundle = await Bun.build({
  entrypoints: [fileURLToPath(new URL("page.ts", import.meta.url))],
});
await Bun.write(join(uiDir, "checks.js"), bundle.outputs[0] as Blob);
// An empty page of the same origin: the checks open the app in frames inside it.
await Bun.write(
  join(uiDir, "frames.html"),
  "<!doctype html><title>Looptone checks</title><body></body>",
);

const url = `http://127.0.0.1:${PORT}`;
const mock = Bun.spawn(["cargo", "run", "--quiet", ...MOCK], {
  cwd: folderOf("native/server"),
  env: {
    ...process.env,
    LOOPTONE_PORT: String(PORT),
    LOOPTONE_DATA_DIR: join(dir, "data"),
    LOOPTONE_UI_DIR: uiDir,
  },
  stdout: "ignore",
  stderr: "inherit",
});
let lists: PlaylistSummary[] = [];
for (const end = Date.now() + 20_000; lists.length === 0; await Bun.sleep(100)) {
  if (mock.exitCode !== null || Date.now() > end) throw new Error("The mock server did not start");
  lists = await fetch(`${url}/api/playlists`).then(
    (r) => r.json() as Promise<PlaylistSummary[]>,
    () => [],
  );
}
const listPath = (name: string) => `/playlist/${lists.find((l) => l.name === name)?.id}`;
const usual = listPath("Mock Usual List");
const long = listPath("Mock Long List");
const jobs: Job[] = Object.entries({
  "/": ".tile",
  "/search?q=mock": ".track-item",
  "/search": ".search-input",
  "/search?q=youtube.com/playlist?list=PLmockmockmock": ".import-card",
  "/library": ".card, .lib-item",
  "/liked": ".song-row",
  "/downloaded": ".song-row",
  "/local": ".song-row",
  "/taste": "legend",
  [usual]: ".add-row",
  [listPath("Mock Empty List")]: ".add-row",
  "/artist/UCmock1": ".track-item",
  "/album/MPREmock2": ".track-item, .song-row",
  "/stats/all": ".heatmap",
  "/stats/week": ".heatmap",
  "/settings": "button",
  "/settings/general": "button",
  "/settings/sound": "button",
  "/settings/karaoke": "button",
  "/settings/about": "button",
}).map(([path, needs]): Job => ({ path, needs, sizes: sizes() }));
jobs.push({ path: "/", needs: ".resume", nowPlaying: true, sizes: sizes() });

const { browserPageId: page } = await orca<{ browserPageId: string }>(
  "tab",
  "create",
  "--url",
  `${url}/frames.html`,
);
const run = async (js: string) =>
  (await orca<{ result: string }>("eval", "--page", page, "--expression", js)).result;

let report: Report = { done: false, looks: 0, found: [], errors: [], steps: [] };
try {
  await run(`import("/checks.js").then(() => "ready")`);
  // The jobs are too long for a command line, so the page fetches them.
  await Bun.write(join(uiDir, "jobs.json"), JSON.stringify({ jobs, site: sizes(SITE_LOOKS) }));
  await run(
    `fetch("/jobs.json").then((r) => r.json()).then(({ jobs, site }) => void check(jobs, site, "${usual}", "${long}"))`,
  );
  for (const end = Date.now() + 120_000; !report.done && Date.now() < end; ) {
    await Bun.sleep(1000);
    report = JSON.parse(await run("JSON.stringify(report)"));
  }
} finally {
  await orca("tab", "close", "--page", page);
  mock.kill();
  await mock.exited;
  rmSync(dir, { recursive: true, force: true });
}

const steps = report.steps.map(({ name, at }) => `${name} at ${at} s`).join(", ");
if (!report.done) report.errors.push(`Ran out of time: ${steps}`);

/** Problems that differ only in the text or the numbers, together: the sizes they show at. */
const problems = new Map<string, Found[]>();
for (const f of report.found) {
  const where = f.nowPlaying ? "Now Playing" : f.path;
  const key = `${where}: ${f.problem.replace(/ ".*?"/g, "").replace(/\d+(\.\d+)?/g, "#")}`;
  problems.set(key, [...(problems.get(key) ?? []), f]);
}
for (const [key, seen] of problems) {
  const widths = [...new Set(seen.map((f) => f.width))].sort((a, b) => a - b);
  const first = seen[0] as Found;
  console.log(`${key}\n  at ${widths.length} widths: ${widths.join(" ")}`);
  console.log(`  such as ${first.width}×${first.height}: ${first.problem}`);
}
for (const error of report.errors) console.log(error);
const ok = problems.size === 0 && report.errors.length === 0;
console.log(
  `${report.looks} looks at ${jobs.length} screens and the site, seed ${seed}: ${ok ? "all fine" : `${problems.size} problems, ${report.errors.length} errors`}`,
);
process.exit(ok ? 0 : 1);
