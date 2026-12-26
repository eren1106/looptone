// YouTube songs saved on this computer for offline play, as YouTube serves them: no conversion, so
// no ffmpeg. Each comes from its direct link (direct.ts), or through yt-dlp when that fails, at most
// MAX_ACTIVE songs at once.
//
// A row in `downloads` is a song the user asked for. It gets its file name only once the whole file
// is in the downloads folder, so a half file is never served. The queue lives in the database: after
// a restart, a song that was queued or half downloaded starts again from the beginning.

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import {
  type Download,
  type DownloadStatus,
  type Track,
  type TrackId,
  type VideoId,
  videoIdOf,
} from "@looptone/core";
import { transaction } from "./db";
import type { SaveSong } from "./direct";
import type { Library } from "./library";
import type { Database } from "./sqlite";
import { runYtDlp, type YtDlp } from "./streams";

export const MAX_ACTIVE = 2;
/** Where yt-dlp writes while it works. Whatever is in it at startup is from a run that stopped. */
const PARTIAL = ".partial";
/** The start of the progress lines yt-dlp prints for Looptone: bytes so far, total, estimated total. */
const PROGRESS = "looptone-progress";
const PROGRESS_LINE = new RegExp(`${PROGRESS} (\\d+) (\\S+) (\\S+)`);

type Row = {
  track_id: VideoId;
  requested_at: number;
  path: string | null;
  bytes: number | null;
  saved_at: number | null;
  failure: string | null;
};

type Job = { percent: number; stop: AbortController };

export type Downloads = ReturnType<typeof createDownloads>;

/** A percent from one of yt-dlp's progress lines, or null for any other line. */
function progressOf(line: string): number | null {
  const match = PROGRESS_LINE.exec(line);
  if (!match) return null;
  const total = Number(match[2]) || Number(match[3]);
  return total > 0 ? Math.min(100, Math.floor((Number(match[1]) / total) * 100)) : null;
}

/** Why yt-dlp failed, in words the user can act on. */
function failureReason(stderr: string): string {
  const lines = stderr.trim().split(/\r?\n/);
  const line = lines.findLast((l) => l.startsWith("ERROR:")) ?? lines.at(-1) ?? "";
  if (
    /getaddrinfo|resolve|unreachable|timed out|connection (refused|reset)|urlopen error/i.test(line)
  )
    return "No internet connection. Try again once you are online.";
  if (/video unavailable|private video|not available|been removed/i.test(line))
    return "This song isn't available on YouTube any more.";
  const message = line
    .replace(/^ERROR:\s*/, "")
    .replace(/^\[[^\]]+\]\s*[\w-]+:\s*/, "")
    .trim();
  return message ? `yt-dlp: ${message.slice(0, 200)}` : "yt-dlp stopped without saying why.";
}

const removeQuietly = (path: string) => {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Still open (a song playing on Windows): the next startup removes it.
  }
};

/** A removed download stops quietly: its job ends with this instead of a failure. */
class Cancelled extends Error {}

type Options = {
  db: Database;
  library: Library;
  /** The downloads folder. Looptone owns it: files no row names are removed at startup. */
  dir: string;
  /** Tried first. Without it, yt-dlp saves every song. */
  saveDirect?: SaveSong;
  ytDlp?: YtDlp;
  now?: () => number;
  /** A song's file is in place: fetch what else it needs offline, such as its lyrics. */
  onSaved?: (id: VideoId) => void;
};

export function createDownloads({
  db,
  library,
  dir,
  saveDirect,
  ytDlp = runYtDlp,
  now = Date.now,
  onSaved,
}: Options) {
  const columns = "track_id, requested_at, path, bytes, saved_at, failure";
  const q = {
    all: db.prepare<Row, []>(
      `SELECT ${columns} FROM downloads ORDER BY requested_at DESC, track_id`,
    ),
    one: db.prepare<Row, { trackId: string }>(
      `SELECT ${columns} FROM downloads WHERE track_id = $trackId`,
    ),
    waiting: db.prepare<{ track_id: VideoId }, []>(
      `SELECT track_id FROM downloads WHERE path IS NULL AND failure IS NULL
       ORDER BY requested_at, track_id`,
    ),
    // Asking again leaves a song that is saved or on its way alone, and tries a failed one again.
    request: db.prepare(
      `INSERT INTO downloads (track_id, requested_at) VALUES ($trackId, $at)
       ON CONFLICT (track_id) DO UPDATE SET requested_at = excluded.requested_at, failure = NULL
       WHERE failure IS NOT NULL`,
    ),
    saved: db.prepare(
      `UPDATE downloads SET path = $path, bytes = $bytes, saved_at = $at, failure = NULL
       WHERE track_id = $trackId`,
    ),
    failed: db.prepare(
      "UPDATE downloads SET failure = $failure WHERE track_id = $trackId AND path IS NULL",
    ),
    remove: db.prepare("DELETE FROM downloads WHERE track_id = $trackId"),
  };
  const active = new Map<VideoId, Job>();
  let closed = false;

  // Make the folder match the database: no half files, no rows without their file, no strays.
  mkdirSync(dir, { recursive: true });
  removeQuietly(join(dir, PARTIAL));
  const named = new Set<string>();
  for (const row of q.all.all()) {
    if (row.path === null) continue;
    if (existsSync(join(dir, row.path))) named.add(row.path);
    else q.remove.run({ trackId: row.track_id });
  }
  for (const entry of readdirSync(dir, { withFileTypes: true }))
    if (entry.isFile() && !named.has(entry.name)) removeQuietly(join(dir, entry.name));

  /** Save a song in a folder of its own, and move the finished file into the downloads folder. */
  async function fetchSong(id: VideoId, job: Job): Promise<string> {
    const work = join(dir, PARTIAL, `${id}-${crypto.randomUUID().slice(0, 8)}`);
    mkdirSync(work, { recursive: true });
    try {
      const saved =
        (await directly(id, work, job)) ??
        (job.stop.signal.aborted ? null : await throughYtDlp(id, work, job));
      if (!saved || job.stop.signal.aborted) throw new Cancelled();
      const name = `${id}${extname(saved).toLowerCase()}`;
      renameSync(join(work, saved), join(dir, name));
      return name;
    } finally {
      removeQuietly(work);
    }
  }

  /** Save a song from its direct link. Null when that fails: yt-dlp gets its turn. */
  async function directly(id: VideoId, work: string, job: Job): Promise<string | null> {
    if (!saveDirect) return null;
    try {
      return await saveDirect(id, work, {
        signal: job.stop.signal,
        onPercent: (percent) => {
          job.percent = percent;
        },
      });
    } catch (e) {
      if (!job.stop.signal.aborted) console.warn(`download ${id}:`, (e as Error).message);
      job.percent = 0;
      return null;
    }
  }

  async function throughYtDlp(id: VideoId, work: string, job: Job): Promise<string> {
    const template = `${PROGRESS} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s`;
    const { code, err } = await ytDlp(
      [
        "--no-playlist",
        "-f",
        "bestaudio",
        "--newline",
        "--no-mtime",
        "--progress-template",
        `download:${template}`,
        "-o",
        join(work, `${id}.%(ext)s`),
        `https://www.youtube.com/watch?v=${id}`,
      ],
      {
        signal: job.stop.signal,
        onLine: (line) => {
          job.percent = progressOf(line) ?? job.percent;
        },
      },
    );
    if (job.stop.signal.aborted) throw new Cancelled();
    if (code !== 0) throw new Error(failureReason(err));
    const saved = readdirSync(work).find(
      (f) => f.startsWith(`${id}.`) && !/\.(part|ytdl)$/.test(f),
    );
    if (!saved) throw new Error("yt-dlp finished without saving the song.");
    return saved;
  }

  function start(id: VideoId): void {
    const job: Job = { percent: 0, stop: new AbortController() };
    active.set(id, job);
    fetchSong(id, job)
      .then(
        (name) => {
          if (closed) return;
          const file = join(dir, name);
          const saved =
            !job.stop.signal.aborted &&
            q.saved.run({ trackId: id, path: name, bytes: statSync(file).size, at: now() })
              .changes > 0;
          // Removed while it finished: the file goes too.
          if (!saved) removeQuietly(file);
          else onSaved?.(id);
        },
        (e: unknown) => {
          if (closed || job.stop.signal.aborted || e instanceof Cancelled) return;
          const reason =
            (e as NodeJS.ErrnoException).code === "ENOENT"
              ? "yt-dlp isn't installed. Install it, then try again."
              : (e as Error).message;
          q.failed.run({ trackId: id, failure: reason });
        },
      )
      .finally(() => {
        if (active.get(id) === job) active.delete(id);
        pump();
      });
  }

  /** Start waiting songs, oldest request first, until MAX_ACTIVE run. */
  function pump(): void {
    if (closed) return;
    for (const { track_id } of q.waiting.all()) {
      if (active.size >= MAX_ACTIVE) return;
      if (!active.has(track_id)) start(track_id);
    }
  }

  const statusOf = (row: Row): DownloadStatus => {
    if (row.path !== null)
      return { state: "done", bytes: row.bytes ?? 0, savedAt: row.saved_at ?? 0 };
    if (row.failure !== null) return { state: "failed", reason: row.failure };
    const job = active.get(row.track_id);
    return job ? { state: "downloading", percent: job.percent } : { state: "queued" };
  };

  pump();

  return {
    /** The songs not saved yet, the latest request on top, then the saved ones in their order. */
    list(): Download[] {
      const all = q.all.all();
      const byId = new Map<TrackId, Row>(all.map((r) => [r.track_id, r]));
      const rows = [
        ...all.filter((r) => r.path === null),
        ...library.order.songs("downloaded").flatMap((s) => byId.get(s.trackId) ?? []),
      ];
      const tracks = new Map(library.tracks(rows.map((r) => r.track_id)).map((t) => [t.id, t]));
      return rows.flatMap((row) => {
        const track = tracks.get(row.track_id);
        return track ? [{ track, requestedAt: row.requested_at, status: statusOf(row) }] : [];
      });
    },

    /**
     * Queue YouTube songs, in the order given. Local files are left out: they are here already.
     * `undo` brings back removed songs, to the place they had in the list.
     */
    request(tracks: readonly Track[], undo = false): void {
      const songs = tracks.flatMap((t) => {
        const id = videoIdOf(t.id);
        return id ? [{ track: t, id }] : [];
      });
      const at = now();
      transaction(db, () => {
        library.saveTracks(songs.map((s) => s.track));
        // A millisecond apart, so that a playlist downloads in its own order.
        for (const [i, s] of songs.entries()) {
          if (!undo && !q.one.get({ trackId: s.id })) library.order.forget("downloaded", s.id);
          q.request.run({ trackId: s.id, at: at + i });
        }
      });
      pump();
    },

    /** Stop a download, or delete a downloaded file. */
    remove(id: TrackId): void {
      const row = q.one.get({ trackId: id });
      q.remove.run({ trackId: id });
      active.get(id as VideoId)?.stop.abort();
      if (row?.path) removeQuietly(join(dir, row.path));
    },

    /** The whole downloaded file of a song, or null when it is not downloaded. */
    file(id: TrackId): string | null {
      const path = q.one.get({ trackId: id })?.path;
      return path ? join(dir, path) : null;
    },

    /** Stop every download and release the statements. Unfinished songs start again next time. */
    close(): void {
      closed = true;
      for (const job of active.values()) job.stop.abort();
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}
