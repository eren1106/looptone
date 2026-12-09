import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KARAOKE_MODEL, type LocalId, type VideoId } from "@looptone/core";
import {
  createKaraoke,
  downloadPercent,
  failureReason,
  karaokeRoutes,
  type Separator,
  separationProgress,
} from "./karaoke";
import type { YtDlpOptions, YtDlpResult } from "./streams";
import { fakeYtDlp, removeTemps, tempDir, until } from "./testing";

afterEach(removeTemps);

const SONG = "video_00001" as VideoId;
const OTHER = "video_00002" as VideoId;

/** One run of the fake audio-separator. The test decides how it goes. */
type Run = {
  args: string[];
  print: (line: string) => void;
  /** Write what the real one writes for these args, and exit 0. */
  finish: () => void;
  fail: (stderr: string) => void;
};

function fakeSeparator(): { separator: Separator; runs: Run[] } {
  const runs: Run[] = [];
  const separator: Separator = (args: string[], options: YtDlpOptions = {}) =>
    new Promise<YtDlpResult>((resolve) => {
      const after = (flag: string) => args[args.indexOf(flag) + 1] ?? "";
      options.signal?.addEventListener("abort", () => resolve({ out: "", err: "", code: 1 }));
      runs.push({
        args,
        print: (line) => options.onLine?.(line),
        finish: () => {
          if (args.includes("--download_model_only")) {
            writeFileSync(join(after("--model_file_dir"), KARAOKE_MODEL), "model");
            writeFileSync(join(after("--model_file_dir"), "mdx_model_data.json"), "{}");
          } else writeFileSync(join(after("--output_dir"), "instrumental.mp3"), "no vocals");
          resolve({ out: "", err: "", code: 0 });
        },
        fail: (err) => resolve({ out: "", err, code: 1 }),
      });
    });
  return { separator, runs };
}

/** `files` names a song file on this computer for each id; the test makes them. */
function setUp(options: { installed?: boolean; files?: Record<string, string> } = {}) {
  const root = tempDir();
  const dir = join(root, "karaoke");
  const paths = new Map<string, string>();
  for (const [id, name] of Object.entries(options.files ?? {})) {
    const path = join(root, name);
    writeFileSync(path, "song");
    paths.set(id, path);
  }
  const fake = fakeSeparator();
  const yt = fakeYtDlp();
  const karaoke = createKaraoke({
    dir,
    fileOf: (id) => paths.get(id) ?? null,
    separator: fake.separator,
    ytDlp: yt.ytDlp,
    installed: () => options.installed ?? true,
  });
  return { dir, karaoke, runs: fake.runs, ytRuns: yt.runs };
}

/** Download the model through the fake, so that songs can be made. */
async function withModel(options: Parameters<typeof setUp>[0] = {}) {
  const s = setUp(options);
  s.karaoke.downloadModel();
  await until(() => s.runs.length === 1);
  s.runs[0]?.finish();
  await until(() => s.karaoke.setup().model.state === "ready");
  return s;
}

describe("karaoke setup", () => {
  test("nothing is downloaded until asked, and the model arrives in one piece", async () => {
    const { karaoke, runs, dir } = setUp();
    expect(karaoke.setup()).toEqual({
      installed: true,
      model: { state: "missing" },
      songs: 0,
      bytes: 0,
    });
    expect(runs).toEqual([]);

    karaoke.downloadModel();
    karaoke.downloadModel();
    await until(() => runs.length === 1);
    expect(runs[0]?.args).toContain("--download_model_only");
    expect(runs[0]?.args).toContain(KARAOKE_MODEL);
    runs[0]?.print("  38%|███▊      | 22.4M/59.1M [00:02<00:03, 12.6MiB/s]");
    expect(karaoke.setup().model).toEqual({ state: "downloading", percent: 38 });
    // A half downloaded model is never taken for a whole one.
    expect(existsSync(join(dir, "models", KARAOKE_MODEL))).toBe(false);

    runs[0]?.finish();
    await until(() => karaoke.setup().model.state === "ready");
    expect(readdirSync(join(dir, "models")).sort()).toEqual([KARAOKE_MODEL, "mdx_model_data.json"]);
    expect(runs.length).toBe(1);
  });

  test("a failed download says why and can be asked again", async () => {
    const { karaoke, runs } = setUp();
    karaoke.downloadModel();
    await until(() => runs.length === 1);
    runs[0]?.fail(
      "2026-12-08 23:28:35.771 - ERROR - separator - Failed to download file from https://example.test",
    );
    await until(() => karaoke.setup().model.state === "failed");
    expect(karaoke.setup().model).toEqual({
      state: "failed",
      reason: "Failed to download file from https://example.test",
    });
    karaoke.downloadModel();
    await until(() => runs.length === 2);
  });

  test("says when audio-separator isn't installed", () => {
    expect(setUp({ installed: false }).karaoke.setup().installed).toBe(false);
  });

  test("removing it deletes the model and every instrumental", async () => {
    const { karaoke, runs, dir } = await withModel({ files: { [SONG]: "song.webm" } });
    karaoke.want([SONG]);
    await until(() => runs.length === 2);
    runs[1]?.finish();
    await until(() => karaoke.file(SONG) !== null);
    expect(karaoke.setup().songs).toBe(1);

    karaoke.removeAll();
    expect(karaoke.setup()).toEqual({
      installed: true,
      model: { state: "missing" },
      songs: 0,
      bytes: 0,
    });
    expect(existsSync(join(dir, "models"))).toBe(false);
  });
});

describe("karaoke songs", () => {
  test("no song is made before the model is here", async () => {
    const { karaoke, runs } = setUp({ files: { [SONG]: "song.webm" } });
    karaoke.want([SONG]);
    await Bun.sleep(20);
    expect(runs).toEqual([]);
    expect(karaoke.songs([SONG])).toEqual({ [SONG]: { state: "queued" } });
  });

  test("a downloaded song is made from its file, with a percent, then served", async () => {
    const { karaoke, runs, ytRuns } = await withModel({ files: { [SONG]: "song.webm" } });
    karaoke.want([SONG]);
    await until(() => runs.length === 2);
    const run = runs[1];
    expect(run?.args[0]).toEndWith("song.webm");
    expect(run?.args).toContain("--single_stem");
    expect(ytRuns).toEqual([]);

    run?.print("  0%|          | 0/62 [00:00<?, ?it/s]");
    run?.print(" 50%|█████     | 31/62 [00:10<00:10,  3.1it/s]");
    expect(karaoke.songs([SONG])).toEqual({ [SONG]: { state: "working", percent: 45 } });
    // A half made song is never served.
    expect(karaoke.file(SONG)).toBeNull();

    run?.finish();
    await until(() => karaoke.file(SONG) !== null);
    expect(karaoke.songs([SONG])).toEqual({ [SONG]: { state: "ready" } });
    expect(karaoke.setup().songs).toBe(1);
  });

  test("a song that is not on this computer is fetched from YouTube first", async () => {
    const { karaoke, runs, ytRuns } = await withModel();
    karaoke.want([SONG]);
    await until(() => ytRuns.length === 1);
    expect(ytRuns[0]?.args).toContain("https://www.youtube.com/watch?v=video_00001");
    ytRuns[0]?.finish("audio", "webm");
    await until(() => runs.length === 2);
    expect(runs[1]?.args[0]).toEndWith("video_00001.webm");
  });

  test("one song at a time; a newer wish replaces what waited, the song being made carries on", async () => {
    const third = "video_00003" as VideoId;
    const { karaoke, runs } = await withModel({
      files: { [SONG]: "a.webm", [OTHER]: "b.webm", [third]: "c.webm" },
    });
    karaoke.want([SONG, OTHER]);
    await until(() => runs.length === 2);
    karaoke.want([third]);
    expect(karaoke.songs([SONG, OTHER, third])).toEqual({
      [SONG]: { state: "working", percent: 0 },
      [OTHER]: { state: "queued" },
      [third]: { state: "queued" },
    });
    runs[1]?.finish();
    await until(() => runs.length === 3);
    expect(runs[2]?.args[0]).toEndWith("c.webm");
  });

  test("a failure says why; asking again tries again", async () => {
    const { karaoke, runs } = await withModel({ files: { [SONG]: "a.webm" } });
    karaoke.want([SONG]);
    await until(() => runs.length === 2);
    runs[1]?.fail("RuntimeError: CUDA out of memory");
    await until(() => karaoke.songs([SONG])[SONG]?.state === "failed");
    expect(karaoke.songs([SONG])).toEqual({
      [SONG]: { state: "failed", reason: "RuntimeError: CUDA out of memory" },
    });
    karaoke.want([SONG]);
    await until(() => runs.length === 3);
  });

  test("a local song's file name has no colon", async () => {
    const local = "local:0123456789abcdef" as LocalId;
    const { karaoke, runs } = await withModel({ files: { [local]: "song.flac" } });
    karaoke.want([local]);
    await until(() => runs.length === 2);
    runs[1]?.finish();
    await until(() => karaoke.file(local) !== null);
    expect(karaoke.file(local)).toEndWith("local-0123456789abcdef.mp3");
  });

  test("clearing songs keeps the model", async () => {
    const { karaoke, runs } = await withModel({ files: { [SONG]: "a.webm" } });
    karaoke.want([SONG]);
    await until(() => runs.length === 2);
    runs[1]?.finish();
    await until(() => karaoke.file(SONG) !== null);
    karaoke.clearSongs();
    expect(karaoke.file(SONG)).toBeNull();
    expect(karaoke.setup().model).toEqual({ state: "ready" });
  });
});

describe("karaoke routes", () => {
  test("asking for songs or the model needs a JSON body; the instrumental streams with ranges", async () => {
    const { karaoke, runs } = await withModel({ files: { [SONG]: "a.webm" } });
    const app = karaokeRoutes(karaoke);

    expect((await app.request("/api/karaoke/model", { method: "POST" })).status).toBe(415);
    expect((await app.request("/api/karaoke/songs", { method: "POST" })).status).toBe(415);

    const asked = await app.request("/api/karaoke/songs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [SONG, "not an id"] }),
    });
    // Nothing else is being made, so it starts at once.
    expect(await asked.json()).toEqual({ [SONG]: { state: "working", percent: 0 } });
    await until(() => runs.length === 2);
    expect((await app.request(`/stream/${SONG}/karaoke`)).status).toBe(404);

    runs[1]?.finish();
    await until(() => karaoke.file(SONG) !== null);
    const status = await app.request(`/api/karaoke/songs?ids=${SONG},${OTHER}`);
    expect(await status.json()).toEqual({
      [SONG]: { state: "ready" },
      [OTHER]: { state: "queued" },
    });
    const part = await app.request(`/stream/${SONG}/karaoke`, {
      headers: { range: "bytes=0-1" },
    });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-type")).toBe("audio/mpeg");
    expect(await part.text()).toBe("no");
  });
});

describe("progress lines", () => {
  test("model download percent", () => {
    expect(downloadPercent("  4%|▍         | 2.57M/59.1M [00:00<00:04, 12.6MiB/s]")).toBe(4);
    expect(downloadPercent("  5%|▍         | 3/62 [00:02<00:43,  1.34it/s]")).toBeNull();
  });

  test("the separation pass counts for 90%, the mix match for the rest", () => {
    const progress = separationProgress();
    expect(progress("  0%|          | 0/62 [00:00<?, ?it/s]")).toBe(0);
    expect(progress("100%|██████████| 62/62 [00:20<00:00,  3.1it/s]")).toBe(90);
    expect(progress("  0%|          | 0/48 [00:00<?, ?it/s]")).toBe(90);
    expect(progress(" 50%|█████     | 24/48 [00:02<00:02, 12it/s]")).toBe(95);
    expect(progress("100%|██████████| 48/48 [00:04<00:00, 12it/s]")).toBe(100);
    expect(progress("INFO - separator - Separation duration: 00:00:28")).toBeNull();
  });

  test("failure reason drops the log prefix", () => {
    expect(
      failureReason("info\n2026-12-08 23:28:35,771 - ERROR - cli - Model file not found\n"),
    ).toBe("Model file not found");
    expect(failureReason("")).toBe("audio-separator stopped without saying why.");
  });
});
