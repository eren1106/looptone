import { expect, test } from "bun:test";
import type { YtDlp, YtDlpResult } from "./streams";
import { aboutRoutes, createTools, isOlder, isOutdated, toolsRoutes } from "./tools";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 6);
const ok = (out: string): YtDlpResult => ({ out, err: "", code: 0 });

/** A fake yt-dlp whose version moves on when it is told to update. */
function fakeYtDlp(version: string, update: () => YtDlpResult & { to?: string }) {
  const calls: string[][] = [];
  const run: YtDlp = async (args) => {
    calls.push(args);
    if (args[0] === "--version") return ok(`${version}\n`);
    const result = update();
    if (result.to) version = result.to;
    return result;
  };
  return { run, calls };
}

const github = (tag: string | null) =>
  (async () =>
    tag
      ? Response.json({ tag_name: tag })
      : new Response("", { status: 503 })) as unknown as typeof fetch;

test("versions compare as dates, with a build number after the date", () => {
  expect(isOlder("2026.08.19", "2026.12.01")).toBe(true);
  expect(isOlder("2026.12.01", "2026.12.01")).toBe(false);
  expect(isOlder("2026.12.01", "2026.12.01.1")).toBe(true);
  expect(isOlder("2026.12.01.1", "2026.12.01")).toBe(false);
});

test("out of date means a newer release, or 90 days old when GitHub can't say", () => {
  expect(isOutdated("2026.08.19", "2026.12.01", NOW)).toBe(true);
  expect(isOutdated("2026.12.01", "2026.12.01", NOW)).toBe(false);
  expect(isOutdated("2026.08.19", null, NOW)).toBe(true);
  expect(isOutdated("2026.11.20", null, NOW)).toBe(false);
  expect(isOutdated(null, "2026.12.01", NOW)).toBe(false);
});

test("status reports the installed version against GitHub's newest", async () => {
  const yt = fakeYtDlp("2026.08.19", () => ok(""));
  const tools = createTools({ ytDlp: yt.run, fetch: github("2026.12.01"), now: () => NOW });
  expect(await tools.status()).toEqual({
    version: "2026.08.19",
    latest: "2026.12.01",
    outdated: true,
    managed: false,
  });
});

test("GitHub is asked once, and its answer is kept for hours", async () => {
  let asked = 0;
  const fetchFn = (async () => {
    asked++;
    return Response.json({ tag_name: "2026.12.01" });
  }) as unknown as typeof fetch;
  let now = NOW;
  const tools = createTools({
    ytDlp: fakeYtDlp("2026.12.01", () => ok("")).run,
    fetch: fetchFn,
    now: () => now,
  });
  await tools.status();
  await tools.status();
  expect(asked).toBe(1);
  now += 7 * 60 * 60 * 1000;
  await tools.status();
  expect(asked).toBe(2);
});

test("with GitHub out of reach, an old copy still counts as out of date", async () => {
  const yt = fakeYtDlp("2026.08.19", () => ok(""));
  const tools = createTools({ ytDlp: yt.run, fetch: github(null), now: () => NOW });
  expect(await tools.status()).toEqual({
    version: "2026.08.19",
    latest: null,
    outdated: true,
    managed: false,
  });
});

test("a missing yt-dlp has no version and nothing to update", async () => {
  const missing: YtDlp = async () => {
    throw new Error("Executable not found in $PATH");
  };
  const tools = createTools({ ytDlp: missing, fetch: github("2026.12.01"), now: () => NOW });
  expect(await tools.status()).toEqual({
    version: null,
    latest: "2026.12.01",
    outdated: false,
    managed: false,
  });
  const result = await tools.update();
  expect(result.ok).toBe(false);
});

test("an update runs yt-dlp --update and reports the new version", async () => {
  const yt = fakeYtDlp("2026.08.19", () => ({
    ...ok("Updated yt-dlp to stable@2026.12.01"),
    to: "2026.12.01",
  }));
  const tools = createTools({ ytDlp: yt.run, fetch: github("2026.12.01"), now: () => NOW });
  const result = await tools.update();
  expect(yt.calls).toContainEqual(["--update"]);
  expect(result).toEqual({
    ok: true,
    status: { version: "2026.12.01", latest: "2026.12.01", outdated: false, managed: false },
  });
});

test("an update yt-dlp refuses gives its reason, without the ERROR prefix", async () => {
  const yt = fakeYtDlp("2026.08.19", () => ({
    out: "",
    err: "WARNING: old\nERROR: You installed yt-dlp with pip or using the wheel from PyPi; Use that to update\n",
    code: 1,
  }));
  const tools = createTools({ ytDlp: yt.run, fetch: github("2026.12.01"), now: () => NOW });
  const result = await tools.update();
  expect(result).toEqual({
    ok: false,
    message: "You installed yt-dlp with pip or using the wheel from PyPi; Use that to update",
    status: { version: "2026.08.19", latest: "2026.12.01", outdated: true, managed: false },
  });
});

test("two clicks at once run one update", async () => {
  let runs = 0;
  const yt = fakeYtDlp("2026.08.19", () => {
    runs++;
    return { ...ok(""), to: "2026.12.01" };
  });
  const tools = createTools({ ytDlp: yt.run, fetch: github("2026.12.01"), now: () => NOW });
  await Promise.all([tools.update(), tools.update()]);
  expect(runs).toBe(1);
});

test("the routes answer with the status, and 409 when an update fails", async () => {
  const yt = fakeYtDlp("2026.08.19", () => ({ out: "", err: "ERROR: no\n", code: 1 }));
  const app = toolsRoutes(
    createTools({ ytDlp: yt.run, fetch: github("2026.12.01"), now: () => NOW }),
  );
  const status = await app.request("/tools/yt-dlp");
  expect(await status.json()).toMatchObject({ version: "2026.08.19", outdated: true });
  const update = await app.request("/tools/yt-dlp/update", { method: "POST" });
  expect(update.status).toBe(409);
  expect(await update.json()).toMatchObject({ ok: false, message: "no" });
});

test("about answers with the version and the library folder", async () => {
  const about = { version: "0.1.0", dataDir: "/mock/looptone" };
  const res = await aboutRoutes(about).request("/about");
  expect(await res.json()).toEqual(about);
});

test("a release the age check would miss still counts: 2 days old, newer one out", () => {
  expect(isOutdated("2026.12.04", "2026.12.05", NOW + DAY)).toBe(true);
});
