import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Download, LocalId, Track, VideoId } from "@looptone/core";
import * as fc from "fast-check";
import { openDatabase } from "./db";
import type { SaveSong } from "./direct";
import { createDownloads, MAX_ACTIVE } from "./downloads";
import { createLibrary } from "./library";
import { libraryRoutes } from "./libraryRoutes";
import { fakeYtDlp, memoryLibrary, removeTemps, tempDir, until } from "./testing";

afterEach(removeTemps);

const song = (n: number): Track => ({
  id: `video_${String(n).padStart(5, "0")}` as VideoId,
  title: `Mock Song ${n}`,
  artists: [{ id: `UC${n}`, name: `Mock Artist ${n}` }],
  durationMs: n * 1000,
  artworkUrl: `https://example.test/${n}.jpg`,
  kind: "official-audio",
});

/** The saved songs in a downloads folder, without the folder yt-dlp works in. */
const savedFiles = (dir: string) => readdirSync(dir).filter((name) => name !== ".partial");

const states = (list: Download[]) =>
  Object.fromEntries(list.map((d) => [d.track.id, d.status.state]));

/** A library in a database file, so that a test can close it and open it again like a restart. */
function onDisk(path = join(tempDir(), "looptone.db"), dir = join(tempDir(), "downloads")) {
  const db = openDatabase(path);
  const library = createLibrary(db);
  const fake = fakeYtDlp();
  const downloads = createDownloads({ db, library, dir, ytDlp: fake.ytDlp, now: () => 5_000 });
  const close = () => {
    downloads.close();
    library.close();
    db.close();
  };
  return { path, dir, downloads, runs: fake.runs, close };
}

describe("downloads", () => {
  test("a song goes from queued to a percent to done, and is still done after a restart", async () => {
    const first = onDisk();
    first.downloads.request([song(1)]);
    await until(() => first.runs.length === 1);
    expect(first.runs[0]?.args).toContain("bestaudio");
    expect(first.runs[0]?.args).toContain("https://www.youtube.com/watch?v=video_00001");
    expect(first.downloads.list()[0]?.status).toEqual({ state: "downloading", percent: 0 });

    first.runs[0]?.progress(256, 1024);
    expect(first.downloads.list()[0]?.status).toEqual({ state: "downloading", percent: 25 });
    first.runs[0]?.progress(512, "NA", 1024);
    expect(first.downloads.list()[0]?.status).toEqual({ state: "downloading", percent: 50 });
    // A half file is never served.
    expect(first.downloads.file(song(1).id)).toBeNull();

    first.runs[0]?.finish("0123456789", "m4a");
    await until(() => first.downloads.list()[0]?.status.state === "done");
    const done = first.downloads.list()[0];
    expect(done).toEqual({
      track: song(1),
      requestedAt: 5_000,
      status: { state: "done", bytes: 10, savedAt: 5_000 },
    });
    expect(savedFiles(first.dir)).toEqual(["video_00001.m4a"]);
    first.close();

    const again = onDisk(first.path, first.dir);
    expect(again.downloads.list()).toEqual([done as Download]);
    expect(again.downloads.file(song(1).id)).toBe(join(first.dir, "video_00001.m4a"));
    expect(again.runs).toEqual([]);
    again.close();
  });

  test(`at most ${MAX_ACTIVE} download at once, in the order they were asked for`, async () => {
    const { downloads, runs } = memoryLibrary();
    downloads.request([song(1), song(2), song(3)]);
    await until(() => runs.length === MAX_ACTIVE);
    expect(states(downloads.list())).toEqual({
      video_00001: "downloading",
      video_00002: "downloading",
      video_00003: "queued",
    });
    runs[1]?.finish();
    await until(() => runs.length === 3);
    expect(runs[2]?.args).toContain("https://www.youtube.com/watch?v=video_00003");
    expect(states(downloads.list())).toEqual({
      video_00001: "downloading",
      video_00002: "done",
      video_00003: "downloading",
    });
  });

  test("a failed download says why, and asking again tries again", async () => {
    const { downloads, runs } = memoryLibrary();
    downloads.request([song(1)]);
    await until(() => runs.length === 1);
    runs[0]?.fail(
      "WARNING: something\nERROR: [youtube] video_00001: Unable to download webpage: <urlopen error [Errno 11001] getaddrinfo failed>",
    );
    await until(() => downloads.list()[0]?.status.state === "failed");
    expect(downloads.list()[0]?.status).toEqual({
      state: "failed",
      reason: "No internet connection. Try again once you are online.",
    });

    downloads.request([song(1)]);
    await until(() => runs.length === 2);
    runs[1]?.fail("ERROR: [youtube] video_00001: Sign in to confirm your age");
    await until(() => downloads.list()[0]?.status.state === "failed");
    expect(downloads.list()[0]?.status).toEqual({
      state: "failed",
      reason: "yt-dlp: Sign in to confirm your age",
    });

    downloads.request([song(1)]);
    await until(() => runs.length === 3);
    runs[2]?.finish();
    await until(() => downloads.list()[0]?.status.state === "done");
  });

  test("asking again for a song that is saved or on its way changes nothing", async () => {
    const { downloads, runs } = memoryLibrary();
    downloads.request([song(1)]);
    await until(() => runs.length === 1);
    downloads.request([song(1)]);
    runs[0]?.finish();
    await until(() => downloads.list()[0]?.status.state === "done");
    downloads.request([song(1)]);
    await Bun.sleep(20);
    expect(runs.length).toBe(1);
    expect(downloads.list().length).toBe(1);
  });

  test("a download cut off by a restart starts again, and its half file is gone", async () => {
    const first = onDisk();
    first.downloads.request([song(1)]);
    await until(() => first.runs.length === 1);
    const partial = join(first.dir, ".partial", "video_00001-cut");
    mkdirSync(partial, { recursive: true });
    writeFileSync(join(partial, "video_00001.webm.part"), "half");
    first.close();

    const again = onDisk(first.path, first.dir);
    expect(existsSync(join(first.dir, ".partial", "video_00001-cut"))).toBe(false);
    expect(again.downloads.file(song(1).id)).toBeNull();
    await until(() => again.runs.length === 1);
    expect(again.downloads.list()[0]?.status.state).toBe("downloading");
    again.runs[0]?.finish("whole");
    await until(() => again.downloads.list()[0]?.status.state === "done");
    expect(again.downloads.file(song(1).id)).toBe(join(first.dir, "video_00001.webm"));
    again.close();
  });

  test("at startup, a row whose file is gone is dropped, and files no row names are removed", async () => {
    const first = onDisk();
    first.downloads.request([song(1)]);
    await until(() => first.runs.length === 1);
    first.runs[0]?.finish();
    await until(() => first.downloads.list()[0]?.status.state === "done");
    first.close();
    rmSync(join(first.dir, "video_00001.webm"));
    writeFileSync(join(first.dir, "video_00009.webm"), "stray");

    const again = onDisk(first.path, first.dir);
    expect(again.downloads.list()).toEqual([]);
    expect(savedFiles(again.dir)).toEqual([]);
    again.close();
  });

  /** A library whose direct links are the test's own, with the fake yt-dlp behind them. */
  function withDirect(saveDirect: SaveSong) {
    const db = openDatabase(":memory:");
    const { ytDlp, runs } = fakeYtDlp();
    const dir = tempDir();
    const library = createLibrary(db);
    return { dir, runs, downloads: createDownloads({ db, library, dir, saveDirect, ytDlp }) };
  }

  test("a song saves from its direct link, and yt-dlp never runs", async () => {
    const { downloads, dir, runs } = withDirect(async (id, into, { onPercent }) => {
      onPercent(60);
      await Bun.sleep(20);
      writeFileSync(join(into, `${id}.m4a`), "direct");
      return `${id}.m4a`;
    });
    downloads.request([song(1)]);
    const status = () => downloads.list()[0]?.status;
    await until(() => Bun.deepEquals(status(), { state: "downloading", percent: 60 }));
    await until(() => status()?.state === "done");
    expect(downloads.file(song(1).id)).toBe(join(dir, "video_00001.m4a"));
    expect(readFileSync(join(dir, "video_00001.m4a"), "utf8")).toBe("direct");
    expect(runs).toEqual([]);
  });

  test("when the direct link fails partway, yt-dlp saves the song from the start", async () => {
    const { downloads, dir, runs } = withDirect(async (id, into, { onPercent }) => {
      writeFileSync(join(into, `${id}.part`), "half");
      onPercent(50);
      throw new Error("YouTube answered 403");
    });
    downloads.request([song(1)]);
    await until(() => runs.length === 1);
    expect(downloads.list()[0]?.status).toEqual({ state: "downloading", percent: 0 });
    runs[0]?.finish("whole");
    await until(() => downloads.list()[0]?.status.state === "done");
    expect(readFileSync(join(dir, "video_00001.webm"), "utf8")).toBe("whole");
  });

  test("a removed song stops its direct download, and yt-dlp doesn't start", async () => {
    let stopped = false;
    const { downloads, dir, runs } = withDirect(
      (_, __, { signal }) =>
        new Promise((___, reject) => {
          signal.addEventListener("abort", () => {
            stopped = true;
            reject(signal.reason);
          });
        }),
    );
    downloads.request([song(1)]);
    downloads.remove(song(1).id);
    await until(() => stopped);
    await Bun.sleep(20);
    expect(runs).toEqual([]);
    expect(downloads.list()).toEqual([]);
    expect(savedFiles(dir)).toEqual([]);
  });

  test("removing stops a running download or deletes the saved file", async () => {
    const { downloads, runs } = memoryLibrary();
    downloads.request([song(1), song(2)]);
    await until(() => runs.length === 2);
    runs[0]?.finish();
    await until(() => downloads.file(song(1).id) !== null);
    const file = downloads.file(song(1).id) as string;

    downloads.remove(song(1).id);
    expect(existsSync(file)).toBe(false);
    downloads.remove(song(2).id);
    expect(runs[1]?.signal?.aborted).toBe(true);
    await Bun.sleep(20);
    expect(downloads.list()).toEqual([]);
    expect(downloads.file(song(2).id)).toBeNull();
  });
});

test("saved songs keep the order the user gave them, below the songs on their way", async () => {
  const { library, downloads, runs } = memoryLibrary();
  const order = () => downloads.list().map((d) => Number(d.track.id.slice(6)));
  const save = async (n: number) => {
    await until(() => runs.some((r) => r.args.at(-1)?.endsWith(song(n).id)));
    runs.findLast((r) => r.args.at(-1)?.endsWith(song(n).id))?.finish();
    await until(() => states(downloads.list())[song(n).id] === "done");
    // The next song is saved in a later millisecond.
    await Bun.sleep(2);
  };
  for (const n of [1, 2, 3]) {
    downloads.request([song(n)]);
    await save(n);
  }
  expect(order()).toEqual([3, 2, 1]);
  library.order.move("downloaded", song(3).id, null);
  expect(order()).toEqual([2, 1, 3]);

  // A song on its way is not in the list yet: it can't be moved, and comes in on top.
  downloads.request([song(4)]);
  expect(library.order.move("downloaded", song(4).id, null)).toBe("not-found");
  await save(4);
  expect(order()).toEqual([4, 2, 1, 3]);

  // An undo brings a removed song back to its place. Downloaded again later, it is a new song.
  downloads.remove(song(1).id);
  downloads.request([song(1)], true);
  await save(1);
  expect(order()).toEqual([4, 2, 1, 3]);
  downloads.remove(song(1).id);
  downloads.request([song(1)]);
  await save(1);
  expect(order()).toEqual([1, 4, 2, 3]);
});

describe("the downloads API", () => {
  function api() {
    const { library, downloads, local, runs } = memoryLibrary();
    const revealed: string[] = [];
    const reveal = (path: string) => {
      revealed.push(path);
    };
    const app = libraryRoutes({ library, downloads, local, reveal });
    const call = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        ...(body === undefined
          ? {}
          : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      });
    return { app, call, runs, revealed, downloads };
  }

  test("reveal opens the file manager at a downloaded song's file", async () => {
    const { call, runs, revealed, downloads } = api();
    await call("POST", "/downloads", { tracks: [song(1)] });
    await until(() => runs.length === 1);
    runs[0]?.finish();
    await until(() => downloads.file(song(1).id) !== null);
    const file = downloads.file(song(1).id) ?? "";
    expect((await call("POST", "/files/video_00001/reveal", {})).status).toBe(204);
    expect(revealed).toEqual([file]);
  });

  test("reveal refuses a song with no file, a bad id, and a body that isn't JSON", async () => {
    const { app, call, revealed } = api();
    expect((await call("POST", "/files/video_00002/reveal", {})).status).toBe(404);
    expect((await call("POST", "/files/bad id/reveal", {})).status).toBe(400);
    const form = await app.request("/files/video_00002/reveal", { method: "POST", body: "{}" });
    expect(form.status).toBe(415);
    expect(revealed).toEqual([]);
  });

  test("POST queues songs and answers with the list; DELETE removes one", async () => {
    const { call, runs } = api();
    const res = await call("POST", "/downloads", { tracks: [song(1), song(2), song(3)] });
    expect(res.status).toBe(202);
    expect(states((await res.json()) as Download[])).toEqual({
      video_00001: "downloading",
      video_00002: "downloading",
      video_00003: "queued",
    });
    await until(() => runs.length === 2);
    expect((await call("DELETE", "/downloads/video_00003")).status).toBe(204);
    const list = (await (await call("GET", "/downloads")).json()) as Download[];
    expect(list.map((d) => d.track.id)).toEqual([song(2).id, song(1).id]);
  });

  test("POST refuses local files and malformed songs", async () => {
    const { call } = api();
    const local: Track = {
      ...song(1),
      id: "local:0123456789abcdef" as LocalId,
      kind: "local-file",
    };
    expect((await call("POST", "/downloads", { tracks: [local] })).status).toBe(400);
    expect((await call("POST", "/downloads", { tracks: [] })).status).toBe(400);
    expect((await call("POST", "/downloads", { tracks: [{ id: "bad" }] })).status).toBe(400);
    expect((await call("DELETE", "/downloads/bad id")).status).toBe(400);
  });
});

test("whatever order songs are asked for, finish, fail and go in, the list and the folder agree", async () => {
  const n = fc.nat(5);
  const step = fc.oneof(
    { weight: 3, arbitrary: fc.record({ ask: fc.uniqueArray(n, { minLength: 1, maxLength: 4 }) }) },
    { weight: 2, arbitrary: fc.record({ remove: n }) },
    { weight: 3, arbitrary: fc.record({ end: n, ok: fc.boolean() }) },
    // The song goes in, and in the same moment the user removes it, and maybe asks again.
    { weight: 2, arbitrary: fc.record({ cross: n, again: fc.boolean() }) },
  );
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 20 }), async (steps) => {
      const { dir, downloads, runs, close } = onDisk();
      /** Songs the user wants, and whether each has ended: true for saved, false for failed. */
      const wanted = new Map<number, boolean | null>();
      const over = new Set<(typeof runs)[number]>();
      const running = () => runs.filter((r) => !over.has(r) && !r.signal?.aborted);
      const songOf = (run: (typeof runs)[number]) =>
        [0, 1, 2, 3, 4, 5].find((i) => run.args.at(-1)?.endsWith(song(i).id)) as number;
      const settle = async () => {
        // Every song still wanted runs as soon as there is room for it.
        await until(() => {
          const waiting = [...wanted.values()].filter((s) => s === null).length;
          return running().length === Math.min(waiting, MAX_ACTIVE);
        });
      };
      const end = async (run: (typeof runs)[number], ok: boolean) => {
        over.add(run);
        const which = songOf(run);
        if (ok) run.finish(`audio of ${which}`);
        else run.fail("ERROR: mock failure");
        wanted.set(which, ok);
        const state = ok ? "done" : "failed";
        await until(() => states(downloads.list())[song(which).id] === state);
      };
      for (const s of steps) {
        if ("ask" in s) {
          downloads.request(s.ask.map(song));
          // Asking again leaves a saved song alone, and tries a failed one again.
          for (const i of s.ask) if (!wanted.get(i)) wanted.set(i, null);
        } else if ("remove" in s) {
          downloads.remove(song(s.remove).id);
          wanted.delete(s.remove);
        } else if ("cross" in s) {
          const run = running()[s.cross % Math.max(1, running().length)];
          if (!run) continue;
          over.add(run);
          const which = songOf(run);
          run.finish(`audio of ${which}`);
          downloads.remove(song(which).id);
          wanted.delete(which);
          if (s.again) {
            downloads.request([song(which)]);
            wanted.set(which, null);
          }
        } else {
          const now = running();
          if (now.length > 0) await end(now[s.end % now.length] as (typeof runs)[number], s.ok);
        }
        await settle();
      }
      while (running().length > 0) {
        await end(running()[0] as (typeof runs)[number], true);
        await settle();
      }
      expect(states(downloads.list())).toEqual(
        Object.fromEntries([...wanted].map(([i, ok]) => [song(i).id, ok ? "done" : "failed"])),
      );
      const saved = [...wanted].filter(([, ok]) => ok).map(([i]) => `${song(i).id}.webm`);
      await until(() => savedFiles(dir).length === saved.length);
      expect(savedFiles(dir).sort()).toEqual(saved.sort());
      close();
    }),
    { numRuns: 40 },
  );
}, 30_000);
