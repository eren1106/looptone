// Helpers for the server tests: temporary folders, and a yt-dlp that never touches the network.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openDatabase } from "./db";
import { createDownloads } from "./downloads";
import { createLibrary } from "./library";
import { createLocalFiles } from "./local";
import type { YtDlp, YtDlpOptions, YtDlpResult } from "./streams";

const temps: string[] = [];

/** A new empty folder. removeTemps() deletes it. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "looptone-"));
  temps.push(dir);
  return dir;
}

export function removeTemps(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** One run of the fake yt-dlp. The test decides how it goes. */
export type FakeRun = {
  args: string[];
  signal: AbortSignal | undefined;
  /** Print a progress line, as the real one does with Looptone's progress template. */
  progress: (done: number, total: number | "NA", estimate?: number) => void;
  /** Save `content` where `-o` says, with `ext`, and exit 0. */
  finish: (content?: string, ext?: string) => void;
  /** Print `stderr` and exit 1. */
  fail: (stderr: string) => void;
};

/** A yt-dlp whose every run waits for the test. A stopped run exits 1, as a killed process does. */
export function fakeYtDlp(): { ytDlp: YtDlp; runs: FakeRun[] } {
  const runs: FakeRun[] = [];
  const ytDlp: YtDlp = (args: string[], options: YtDlpOptions = {}) =>
    new Promise<YtDlpResult>((resolve) => {
      const output = args[args.indexOf("-o") + 1] ?? "";
      options.signal?.addEventListener("abort", () => resolve({ out: "", err: "", code: 1 }));
      runs.push({
        args,
        signal: options.signal,
        progress: (done, total, estimate) =>
          options.onLine?.(`looptone-progress ${done} ${total} ${estimate ?? "NA"}`),
        finish: (content = "fake audio", ext = "webm") => {
          const file = output.replace("%(ext)s", ext);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, content);
          resolve({ out: "", err: "", code: 0 });
        },
        fail: (stderr) => resolve({ out: "", err: stderr, code: 1 }),
      });
    });
  return { ytDlp, runs };
}

/** A library in memory, with downloads in a temporary folder and the fake yt-dlp. */
export function memoryLibrary() {
  const db = openDatabase(":memory:");
  const library = createLibrary(db);
  const fake = fakeYtDlp();
  const downloads = createDownloads({ db, library, dir: tempDir(), ytDlp: fake.ytDlp });
  const local = createLocalFiles({ db, library });
  return { db, library, downloads, local, runs: fake.runs };
}

/** Wait until `check` passes, for up to 2 s. For work that runs on its own, like downloads. */
export async function until(check: () => boolean): Promise<void> {
  for (let waited = 0; !check(); waited += 5) {
    if (waited > 2000) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}
