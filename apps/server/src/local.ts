// Songs in the user's own music folders. A scan walks each folder, reads the tags of every audio
// file with music-metadata, and keeps the database in step with the folders: new files are added,
// changed files are read again, and files that are gone are dropped.

import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import {
  LOCAL_PREFIX,
  type LocalId,
  type LocalLibrary,
  type LocalScan,
  parseLocalId,
  type Track,
  type TrackId,
} from "@looptone/core";
import { type IAudioMetadata, parseFile } from "music-metadata";
import { transaction } from "./db";
import type { Library } from "./library";
import type { Database } from "./sqlite";

/** The audio files a scan picks up. */
export const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([
  ".mp3",
  ".m4a",
  ".aac",
  ".flac",
  ".ogg",
  ".opus",
  ".wav",
]);

const FOLDERS_KEY = "music_folders";
const LAST_SCAN_KEY = "last_scan";

/** The same file always gets the same id. Windows paths ignore case, so they are compared lowercase. */
const pathKey = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

const hash16 = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The id of the song in the file at `path`: "local:" and a hash of the path. */
export const localId = (path: string): LocalId =>
  parseLocalId(`${LOCAL_PREFIX}${hash16(pathKey(path))}`) as LocalId;

type FileRow = {
  track_id: LocalId;
  path: string;
  folder: string;
  bytes: number;
  modified_at: number;
  found_at: number;
};

export type LocalFiles = ReturnType<typeof createLocalFiles>;

type Options = {
  db: Database;
  library: Library;
  now?: () => number;
};

export function createLocalFiles({ db, library, now = Date.now }: Options) {
  const q = {
    setting: db.prepare<{ value: string }, { key: string }>(
      "SELECT value FROM settings WHERE key = $key",
    ),
    saveSetting: db.prepare(
      `INSERT INTO settings (key, value) VALUES ($key, $value)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ),
    files: db.prepare<FileRow, []>("SELECT * FROM local_files"),
    listed: db.prepare<{ track_id: LocalId; found_at: number }, []>(
      "SELECT track_id, found_at FROM local_files ORDER BY found_at DESC, path",
    ),
    path: db.prepare<{ path: string }, { trackId: string }>(
      "SELECT path FROM local_files WHERE track_id = $trackId",
    ),
    saveFile: db.prepare(
      `INSERT INTO local_files (track_id, path, folder, bytes, modified_at, found_at)
       VALUES ($trackId, $path, $folder, $bytes, $modifiedAt, $foundAt)
       ON CONFLICT (track_id) DO UPDATE SET
         path = excluded.path, folder = excluded.folder, bytes = excluded.bytes,
         modified_at = excluded.modified_at`,
    ),
    dropFile: db.prepare("DELETE FROM local_files WHERE track_id = $trackId"),
  };

  const readSetting = <T>(key: string, fallback: T): T => {
    const row = q.setting.get({ key });
    return row ? (JSON.parse(row.value) as T) : fallback;
  };
  const writeSetting = (key: string, value: unknown) =>
    q.saveSetting.run({ key, value: JSON.stringify(value) });

  let scanning: { found: number } | null = null;
  /** The scan running now, and whether another must follow it because the folders changed. */
  let running: Promise<void> | null = null;
  let again = false;

  /** A song for the file: its tags, or its file name when it has none. */
  async function readTrack(path: string, id: LocalId, modifiedAt: number): Promise<Track> {
    let meta: IAudioMetadata | null = null;
    try {
      meta = await parseFile(path);
    } catch {
      // Not readable as audio tags: the file name stands in, and the browser still tries to play it.
    }
    const tags = meta?.common;
    const names = tags?.artists?.length ? tags.artists : tags?.artist ? [tags.artist] : [];
    const albumArtist = tags?.albumArtist ?? names[0] ?? "";
    const album = tags?.album?.trim();
    return {
      id,
      title: tags?.title?.trim() || basename(path, extname(path)),
      artists: names.map((name) => ({ id: "", name })),
      ...(album
        ? { album: { id: `local-album:${hash16(`${albumArtist}\n${album}`)}`, name: album } }
        : {}),
      durationMs: Math.round((meta?.format.duration ?? 0) * 1000),
      // The modified time is in the URL, so a changed cover is never served from a stale cache.
      artworkUrl: tags?.picture?.length ? `/api/local/${id}/cover?v=${modifiedAt}` : "",
      kind: "local-file",
    };
  }

  async function runScan(): Promise<void> {
    const folders = readSetting<string[]>(FOLDERS_KEY, []);
    // By id, not by path: Windows gives a file renamed only in letter case a new path, not a new id.
    const known = new Map(q.files.all().map((row) => [row.track_id, row]));
    const seen = new Set<LocalId>();
    const unreadable: string[] = [];
    let added = 0;
    scanning = { found: 0 };
    for (const folder of folders) {
      let names: string[];
      try {
        names = await readdir(folder, { recursive: true });
      } catch {
        // A drive that is not plugged in: keep its songs until it can be read again.
        unreadable.push(folder);
        for (const row of known.values()) if (row.folder === folder) seen.add(row.track_id);
        continue;
      }
      for (const name of names) {
        if (!AUDIO_EXTENSIONS.has(extname(name).toLowerCase())) continue;
        const path = join(folder, name);
        const id = localId(path);
        if (seen.has(id)) continue;
        const info = await stat(path).catch(() => null);
        if (!info?.isFile()) continue;
        seen.add(id);
        scanning.found++;
        const old = known.get(id);
        const modifiedAt = Math.round(info.mtimeMs);
        const same = old?.path === path && old.bytes === info.size;
        if (same && old.modified_at === modifiedAt) continue;
        const track = await readTrack(path, id, modifiedAt);
        transaction(db, () => {
          library.saveTracks([track]);
          q.saveFile.run({
            trackId: id,
            path,
            folder,
            bytes: info.size,
            modifiedAt,
            foundAt: old?.found_at ?? now(),
          });
        });
        if (!old) added++;
      }
    }
    let removed = 0;
    transaction(db, () => {
      for (const row of known.values())
        if (!seen.has(row.track_id)) {
          q.dropFile.run({ trackId: row.track_id });
          removed++;
        }
    });
    const result: LocalScan = { finishedAt: now(), songs: seen.size, added, removed, unreadable };
    writeSetting(LAST_SCAN_KEY, result);
  }

  /** Scan the folders. A scan asked for while one runs follows it, so the last folders win. */
  function scan(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await runScan();
        } while (again);
      } finally {
        scanning = null;
        running = null;
      }
    })();
    return running;
  }

  return {
    folders: (): string[] => readSetting<string[]>(FOLDERS_KEY, []),

    /** Save the music folders and scan them. Songs from folders no longer listed are dropped. */
    setFolders(folders: readonly string[]): Promise<void> {
      writeSetting(FOLDERS_KEY, folders);
      return scan();
    },

    scan,

    state(): LocalLibrary {
      const rows = q.listed.all();
      const tracks = new Map(library.tracks(rows.map((r) => r.track_id)).map((t) => [t.id, t]));
      return {
        folders: readSetting<string[]>(FOLDERS_KEY, []),
        scanning: scanning && { ...scanning },
        lastScan: readSetting<LocalScan | null>(LAST_SCAN_KEY, null),
        tracks: rows.flatMap((r) => {
          const track = tracks.get(r.track_id);
          return track ? [{ track, addedAt: r.found_at }] : [];
        }),
      };
    },

    /** The file of a local song, or null when no scan found one for this id. */
    file(id: TrackId): string | null {
      return q.path.get({ trackId: id })?.path ?? null;
    },

    /** The picture embedded in a local song's file, or null when it has none. */
    async cover(id: TrackId): Promise<{ format: string; data: Uint8Array } | null> {
      const path = q.path.get({ trackId: id })?.path;
      if (!path) return null;
      const meta = await parseFile(path).catch(() => null);
      return meta?.common.picture?.[0] ?? null;
    },

    close(): void {
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}
