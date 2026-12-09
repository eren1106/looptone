// Karaoke: instrumentals made on this computer by audio-separator, a vocal remover the owner
// installs themselves (LOOPTONE_SEPARATOR, else the one on the PATH). Its model is downloaded only
// when the owner asks. Songs are made one at a time, since each one keeps the GPU busy.
//
// The folder: `models` holds the model, `songs` the finished instrumentals, and `.work` whatever
// is still being made, so that a half file is never served or mistaken for a model.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  KARAOKE_MODEL,
  type KaraokeModel,
  type KaraokeSetup,
  type KaraokeSong,
  type KaraokeSongs,
  parseTrackId,
  type TrackId,
  videoIdOf,
} from "@looptone/core";
import { type Context, Hono } from "hono";
import { serveFile } from "./files";
import { readLines, runYtDlp, type YtDlp, type YtDlpOptions, type YtDlpResult } from "./streams";

const WORK = ".work";
/** The instrumentals are MP3: every browser plays it, at a third of the size of FLAC. */
const FORMAT = "mp3";
/** Most songs at once a client may ask about: the one playing and the next few. */
const MAX_ASKED = 5;

export type Separator = (args: string[], options?: YtDlpOptions) => Promise<YtDlpResult>;

const separatorBin = () => process.env.LOOPTONE_SEPARATOR ?? "audio-separator";

/**
 * Run audio-separator and collect what it prints. Its progress bars and log go to stderr, so
 * `onLine` hears the lines of both streams.
 */
export const runSeparator: Separator = async (args, options = {}) => {
  const proc = Bun.spawn([separatorBin(), ...args], {
    stdout: "pipe",
    stderr: "pipe",
    // Python writes paths and its progress bars in UTF-8 rather than the Windows code page.
    env: { ...process.env, PYTHONUTF8: "1" },
  });
  const stop = () => proc.kill();
  options.signal?.addEventListener("abort", stop, { once: true });
  try {
    const [out, err, code] = await Promise.all([
      readLines(proc.stdout, options.onLine),
      readLines(proc.stderr, options.onLine),
      proc.exited,
    ]);
    return { out, err, code };
  } finally {
    options.signal?.removeEventListener("abort", stop);
  }
};

/** A percent from a download progress bar ("38%|███▊ | 22.4M/59.1M"), or null for another line. */
export function downloadPercent(line: string): number | null {
  const match = /(\d{1,3})%\|.*iB/.exec(line);
  return match ? Math.min(100, Number(match[1])) : null;
}

/**
 * Follows a separation's progress bars ("12/62 [00:04<…"). An MDX model runs two passes over the
 * song: the separation itself, then a short one that matches the mix. The first counts for 90%.
 */
export function separationProgress(): (line: string) => number | null {
  let pass = 0;
  let total = 0;
  let done = -1;
  return (line) => {
    const match = /\|\s*(\d+)\/(\d+) \[/.exec(line);
    if (!match) return null;
    const [n, of] = [Number(match[1]), Number(match[2])];
    if (of === 0) return null;
    if (total && (of !== total || n < done)) pass++;
    total = of;
    done = n;
    const part = Math.min(1, n / of);
    return Math.floor(pass === 0 ? part * 90 : 90 + part * 10);
  };
}

/** Why audio-separator failed, in one line without its timestamp and logger name. */
export function failureReason(text: string): string {
  const lines = text
    .split(/\r?\n|\r/)
    .map((l) => l.trim())
    .filter(Boolean);
  const line = lines.findLast((l) => /error|exception/i.test(l)) ?? lines.at(-1) ?? "";
  const message = line.replace(/^[\d-]+ [\d:.,]+ - \w+ - [\w.]+ - /, "").trim();
  return message ? message.slice(0, 200) : "audio-separator stopped without saying why.";
}

const removeQuietly = (path: string) => {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Still open (a song playing on Windows): it goes with the next clear or startup.
  }
};

/** A song's file name: a local id's ":" is not allowed in Windows file names. */
const nameOf = (id: TrackId) => id.replace(":", "-");

type Options = {
  /** The karaoke folder. Looptone owns it. */
  dir: string;
  /** A song's file on this computer, downloaded or local, or null to fetch it from YouTube. */
  fileOf: (id: TrackId) => string | null;
  separator?: Separator;
  ytDlp?: YtDlp;
  /** audio-separator is installed. */
  installed?: () => boolean;
};

export function createKaraoke({
  dir,
  fileOf,
  separator = runSeparator,
  ytDlp = runYtDlp,
  installed = () => Bun.which(separatorBin()) !== null,
}: Options) {
  const models = join(dir, "models");
  const songs = join(dir, "songs");
  const work = join(dir, WORK);
  let download: { percent: number; stop: AbortController } | null = null;
  let downloadFailure: string | null = null;
  /** The song being made. */
  let job: { id: TrackId; percent: number; stop: AbortController } | null = null;
  let waiting: TrackId[] = [];
  const failures = new Map<TrackId, string>();
  let closed = false;

  removeQuietly(work);
  mkdirSync(songs, { recursive: true });

  const songFile = (id: TrackId) => join(songs, `${nameOf(id)}.${FORMAT}`);
  const modelReady = () => existsSync(join(models, KARAOKE_MODEL));
  const workDir = (name: string) => {
    const path = join(work, `${name}-${crypto.randomUUID().slice(0, 8)}`);
    mkdirSync(path, { recursive: true });
    return path;
  };

  function model(): KaraokeModel {
    if (download) return { state: "downloading", percent: download.percent };
    if (modelReady()) return { state: "ready" };
    if (downloadFailure) return { state: "failed", reason: downloadFailure };
    return { state: "missing" };
  }

  function setup(): KaraokeSetup {
    let count = 0;
    let bytes = 0;
    for (const entry of readdirSync(songs, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      count++;
      bytes += statSync(join(songs, entry.name)).size;
    }
    return { installed: installed(), model: model(), songs: count, bytes };
  }

  /** Download into a folder of its own, and move the files into `models` once all are there. */
  async function fetchModel(stop: AbortController): Promise<void> {
    const into = workDir("model");
    try {
      const { code, out, err } = await separator(
        ["--download_model_only", "-m", KARAOKE_MODEL, "--model_file_dir", into],
        {
          signal: stop.signal,
          onLine: (line) => {
            if (download) download.percent = downloadPercent(line) ?? download.percent;
          },
        },
      );
      if (stop.signal.aborted) return;
      if (code !== 0 || !existsSync(join(into, KARAOKE_MODEL)))
        throw new Error(failureReason(`${out}\n${err}`));
      mkdirSync(models, { recursive: true });
      for (const name of readdirSync(into)) renameSync(join(into, name), join(models, name));
    } finally {
      removeQuietly(into);
    }
  }

  /** The song's audio on this computer, fetched from YouTube into `into` when it is not. */
  async function sourceOf(id: TrackId, into: string, stop: AbortController): Promise<string> {
    const file = fileOf(id);
    if (file && existsSync(file)) return file;
    const videoId = videoIdOf(id);
    if (!videoId) throw new Error("This song's file is gone.");
    const { code, err } = await ytDlp(
      [
        "--no-playlist",
        "-f",
        "bestaudio",
        "-o",
        join(into, `${videoId}.%(ext)s`),
        `https://www.youtube.com/watch?v=${videoId}`,
      ],
      { signal: stop.signal },
    );
    const saved = readdirSync(into).find(
      (f) => f.startsWith(`${videoId}.`) && !f.endsWith(".part"),
    );
    if (code !== 0 || !saved)
      throw new Error(`Couldn't get the song from YouTube. ${failureReason(err)}`);
    return join(into, saved);
  }

  async function makeSong(id: TrackId, stop: AbortController): Promise<void> {
    const into = workDir(nameOf(id));
    try {
      const source = await sourceOf(id, into, stop);
      if (stop.signal.aborted) return;
      const progress = separationProgress();
      const { code, out, err } = await separator(
        [
          source,
          "-m",
          KARAOKE_MODEL,
          "--model_file_dir",
          models,
          "--output_dir",
          into,
          "--single_stem",
          "Instrumental",
          "--output_format",
          FORMAT,
          "--output_bitrate",
          "320k",
          "--custom_output_names",
          JSON.stringify({ Instrumental: "instrumental" }),
        ],
        {
          signal: stop.signal,
          onLine: (line) => {
            if (job?.id === id) job.percent = progress(line) ?? job.percent;
          },
        },
      );
      if (stop.signal.aborted) return;
      const made = join(into, `instrumental.${FORMAT}`);
      if (code !== 0 || !existsSync(made)) throw new Error(failureReason(`${out}\n${err}`));
      renameSync(made, songFile(id));
    } finally {
      removeQuietly(into);
    }
  }

  /** Make the next waiting song, if the vocal remover is ready and nothing else is being made. */
  function pump(): void {
    if (closed || job || download || !modelReady()) return;
    const id = waiting.shift();
    if (!id) return;
    if (existsSync(songFile(id))) {
      pump();
      return;
    }
    const stop = new AbortController();
    const current = { id, percent: 0, stop };
    job = current;
    makeSong(id, stop)
      .catch((e: unknown) => {
        if (closed || stop.signal.aborted) return;
        failures.set(
          id,
          (e as NodeJS.ErrnoException).code === "ENOENT"
            ? "audio-separator isn't installed."
            : (e as Error).message,
        );
      })
      .finally(() => {
        if (job === current) job = null;
        pump();
      });
  }

  function songOf(id: TrackId): KaraokeSong {
    if (existsSync(songFile(id))) return { state: "ready" };
    if (job?.id === id) return { state: "working", percent: job.percent };
    const failure = failures.get(id);
    if (failure) return { state: "failed", reason: failure };
    return { state: "queued" };
  }

  return {
    setup,

    /** Start downloading the model. Asking while it downloads, or once it is here, does nothing. */
    downloadModel(): void {
      if (download || modelReady() || closed) return;
      downloadFailure = null;
      const current = { percent: 0, stop: new AbortController() };
      download = current;
      fetchModel(current.stop)
        .catch((e: unknown) => {
          if (current.stop.signal.aborted) return;
          downloadFailure =
            (e as NodeJS.ErrnoException).code === "ENOENT"
              ? "audio-separator isn't installed."
              : (e as Error).message;
        })
        .finally(() => {
          if (download === current) download = null;
          pump();
        });
    },

    /** Stop everything and delete the model and every instrumental. */
    removeAll(): void {
      download?.stop.abort();
      download = null;
      downloadFailure = null;
      job?.stop.abort();
      waiting = [];
      failures.clear();
      removeQuietly(models);
      removeQuietly(songs);
      mkdirSync(songs, { recursive: true });
    },

    /** Delete the instrumentals made so far. The model stays. */
    clearSongs(): void {
      failures.clear();
      for (const name of readdirSync(songs)) removeQuietly(join(songs, name));
    },

    /**
     * The songs wanted now, the most wanted first: they replace whatever was waiting. A song that
     * failed is tried again. The song being made carries on.
     */
    want(ids: readonly TrackId[]): void {
      for (const id of ids) failures.delete(id);
      waiting = ids.filter((id) => id !== job?.id && !existsSync(songFile(id)));
      pump();
    },

    songs(ids: readonly TrackId[]): KaraokeSongs {
      return Object.fromEntries(ids.map((id) => [id, songOf(id)]));
    },

    /** A song's instrumental, or null until it is made. */
    file(id: TrackId): string | null {
      const path = songFile(id);
      return existsSync(path) ? path : null;
    },

    close(): void {
      closed = true;
      download?.stop.abort();
      job?.stop.abort();
    },
  };
}

export type Karaoke = ReturnType<typeof createKaraoke>;

/** Track ids from a comma list or a JSON array, the bad ones left out. */
function idsOf(values: unknown[]): TrackId[] {
  const ids = values.flatMap((v) => (typeof v === "string" ? (parseTrackId(v) ?? []) : []));
  return [...new Set(ids)].slice(0, MAX_ASKED);
}

/** A JSON body makes a page from another site ask the server first, which it never allows. */
const jsonOnly = (c: Context) =>
  (c.req.header("content-type") ?? "").startsWith("application/json")
    ? null
    : c.json({ error: "Send a JSON body" }, 415);

export function karaokeRoutes(karaoke: Karaoke) {
  const app = new Hono();

  app.get("/api/karaoke", (c) => c.json(karaoke.setup()));

  app.post("/api/karaoke/model", (c) => {
    const refused = jsonOnly(c);
    if (refused) return refused;
    karaoke.downloadModel();
    return c.json(karaoke.setup(), 202);
  });

  app.delete("/api/karaoke/model", (c) => {
    karaoke.removeAll();
    return c.json(karaoke.setup());
  });

  app.delete("/api/karaoke/songs", (c) => {
    karaoke.clearSongs();
    return c.json(karaoke.setup());
  });

  app.get("/api/karaoke/songs", (c) =>
    c.json(karaoke.songs(idsOf((c.req.query("ids") ?? "").split(",")))),
  );

  app.post("/api/karaoke/songs", async (c) => {
    const refused = jsonOnly(c);
    if (refused) return refused;
    const body = await c.req.json<{ ids?: unknown }>().catch(() => ({ ids: undefined }));
    const ids = idsOf(Array.isArray(body.ids) ? body.ids : []);
    karaoke.want(ids);
    return c.json(karaoke.songs(ids));
  });

  /** A song's instrumental, with byte ranges for seeking. */
  app.get("/stream/:id/karaoke", async (c) => {
    const id = parseTrackId(c.req.param("id"));
    if (!id) return c.json({ error: "Bad track id" }, 400);
    const file = karaoke.file(id);
    const served = file && (await serveFile(file, c.req.header("range")));
    return served || c.json({ error: "No instrumental for this song yet" }, 404);
  });

  return app;
}
