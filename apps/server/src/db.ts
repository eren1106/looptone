import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type Database, openSqlite } from "./sqlite";

/** The folder that holds the database: LOOPTONE_DATA_DIR, else the platform's app data folder. */
export function dataDir(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (env.LOOPTONE_DATA_DIR) return env.LOOPTONE_DATA_DIR;
  if (platform === "win32")
    return join(env.APPDATA || join(home, "AppData", "Roaming"), "Looptone");
  if (platform === "darwin") return join(home, "Library", "Application Support", "Looptone");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "looptone");
}

/**
 * One entry per schema version: entry N moves a database from version N to N + 1.
 * Append new entries; never edit one that has shipped.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE artists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE albums (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE tracks (
    video_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    album_id TEXT REFERENCES albums (id),
    duration_ms INTEGER NOT NULL,
    artwork_url TEXT NOT NULL,
    kind TEXT NOT NULL
  ) WITHOUT ROWID;

  -- A track's credited artists in order. artist_id is null when YouTube gave only a name.
  CREATE TABLE track_artists (
    video_id TEXT NOT NULL REFERENCES tracks (video_id),
    position INTEGER NOT NULL,
    artist_id TEXT REFERENCES artists (id),
    name TEXT NOT NULL,
    PRIMARY KEY (video_id, position)
  ) WITHOUT ROWID;
  CREATE INDEX track_artists_artist ON track_artists (artist_id);

  CREATE TABLE playlists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    imported_from TEXT,
    imported_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE playlist_tracks (
    playlist_id TEXT NOT NULL REFERENCES playlists (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    video_id TEXT NOT NULL REFERENCES tracks (video_id),
    added_at INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, position)
  ) WITHOUT ROWID;
  CREATE INDEX playlist_tracks_video ON playlist_tracks (video_id);

  -- One row per listen. ended = 1 when the song played to its end.
  CREATE TABLE plays (
    id TEXT PRIMARY KEY,
    video_id TEXT NOT NULL REFERENCES tracks (video_id),
    played_at INTEGER NOT NULL,
    ms_listened INTEGER NOT NULL,
    position_ms INTEGER NOT NULL,
    ended INTEGER NOT NULL CHECK (ended IN (0, 1))
  );
  CREATE INDEX plays_played_at ON plays (played_at);
  CREATE INDEX plays_video ON plays (video_id, played_at);

  CREATE TABLE feedback (
    video_id TEXT NOT NULL REFERENCES tracks (video_id),
    kind TEXT NOT NULL CHECK (kind IN ('like', 'dislike', 'hide')),
    at INTEGER NOT NULL,
    PRIMARY KEY (video_id, kind)
  ) WITHOUT ROWID;
  CREATE INDEX feedback_kind_at ON feedback (kind, at);

  CREATE TABLE downloads (
    video_id TEXT PRIMARY KEY REFERENCES tracks (video_id),
    path TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    saved_at INTEGER NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID;
  `,
  // 'import': a song came in with an imported playlist, a weak like for recommendations.
  // SQLite cannot change a CHECK constraint, so the table is copied.
  `
  CREATE TABLE feedback_next (
    video_id TEXT NOT NULL REFERENCES tracks (video_id),
    kind TEXT NOT NULL CHECK (kind IN ('like', 'dislike', 'hide', 'import')),
    at INTEGER NOT NULL,
    PRIMARY KEY (video_id, kind)
  ) WITHOUT ROWID;
  INSERT INTO feedback_next (video_id, kind, at) SELECT video_id, kind, at FROM feedback;
  DROP TABLE feedback;
  ALTER TABLE feedback_next RENAME TO feedback;
  CREATE INDEX feedback_kind_at ON feedback (kind, at);
  `,
  // One name for a song everywhere: track_id holds a YouTube video id or a local file's id.
  // RENAME COLUMN also rewrites the foreign keys and indexes that name the column.
  `
  ALTER TABLE tracks RENAME COLUMN video_id TO track_id;
  ALTER TABLE track_artists RENAME COLUMN video_id TO track_id;
  ALTER TABLE playlist_tracks RENAME COLUMN video_id TO track_id;
  ALTER TABLE plays RENAME COLUMN video_id TO track_id;
  ALTER TABLE feedback RENAME COLUMN video_id TO track_id;
  ALTER TABLE downloads RENAME COLUMN video_id TO track_id;
  DROP INDEX playlist_tracks_video;
  CREATE INDEX playlist_tracks_track ON playlist_tracks (track_id);
  DROP INDEX plays_video;
  CREATE INDEX plays_track ON plays (track_id, played_at);
  `,
  // Downloads become a queue that survives a restart: a row is a song the user asked to download.
  // path (a file name in the downloads folder), bytes and saved_at are set once the whole file is in
  // place, never before. failure says why the last try failed. lyrics: LRCLIB's answer, saved with
  // the song from Phase 3 on.
  `
  CREATE TABLE downloads_next (
    track_id TEXT PRIMARY KEY REFERENCES tracks (track_id),
    requested_at INTEGER NOT NULL,
    path TEXT,
    bytes INTEGER,
    saved_at INTEGER,
    failure TEXT,
    lyrics TEXT,
    CHECK ((path IS NULL) = (bytes IS NULL) AND (path IS NULL) = (saved_at IS NULL)),
    CHECK (path IS NULL OR failure IS NULL)
  ) WITHOUT ROWID;
  INSERT INTO downloads_next (track_id, requested_at, path, bytes, saved_at)
    SELECT track_id, saved_at, path, bytes, saved_at FROM downloads;
  DROP TABLE downloads;
  ALTER TABLE downloads_next RENAME TO downloads;
  CREATE INDEX downloads_requested ON downloads (requested_at);
  `,
  // Songs found in the user's music folders. Each file is a track whose id is "local:" and a hash
  // of its path, so likes and playlists find it again after a rescan. bytes and modified_at let a
  // rescan skip files that did not change. found_at is when the song first showed up.
  `
  CREATE TABLE local_files (
    track_id TEXT PRIMARY KEY REFERENCES tracks (track_id),
    path TEXT NOT NULL UNIQUE,
    folder TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    modified_at INTEGER NOT NULL,
    found_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX local_files_found ON local_files (found_at);
  `,
  // LRCLIB's answer per song: record is its JSON (instrumental, plainLyrics, syncedLyrics), or null
  // when LRCLIB had none at checked_at. No foreign key: a song can show lyrics before it is saved.
  `
  CREATE TABLE lyrics (
    track_id TEXT PRIMARY KEY,
    record TEXT,
    checked_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  `,
  // Home's mixes, one row per kind: record is the kind's mixes as JSON, built for built_for (a day,
  // the Monday of a week, or a day and its part). A new day replaces the row.
  `
  CREATE TABLE mixes (
    slot TEXT PRIMARY KEY,
    built_for TEXT NOT NULL,
    record TEXT NOT NULL
  ) WITHOUT ROWID;
  `,
  // Home no longer shows mixes.
  "DROP TABLE mixes;",
  // The order the user gave Liked songs, Downloaded and Local files. The highest place is on top. A
  // song without a place came in after the last move, and goes above all that have one.
  `
  CREATE TABLE song_order (
    list TEXT NOT NULL CHECK (list IN ('liked', 'downloaded', 'local')),
    track_id TEXT NOT NULL REFERENCES tracks (track_id),
    place INTEGER NOT NULL,
    PRIMARY KEY (list, track_id)
  ) WITHOUT ROWID;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Open (or create) the database at `path` and bring its schema up to date. ":memory:" for tests. */
export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = openSqlite(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  try {
    migrate(db);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

export const schemaVersion = (db: Database): number =>
  (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;

/**
 * Apply each missing migration with its version bump in one transaction. The version is read again
 * under the write lock, so a second server starting at the same moment skips what the first applied.
 */
function migrate(db: Database): void {
  const found = schemaVersion(db);
  if (found > SCHEMA_VERSION)
    throw new Error(
      `The database has schema ${found}, but this Looptone knows only up to ${SCHEMA_VERSION}. Update Looptone.`,
    );
  for (let version = found; version < SCHEMA_VERSION; version++) {
    transaction(db, () => {
      if (schemaVersion(db) !== version) return;
      db.exec(MIGRATIONS[version] as string);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
  }
}

/**
 * Run `fn` in one write transaction, or inside the caller's when one is open.
 * Not db.transaction(): its statements stay open, and on Windows close() then keeps the file locked.
 */
export function transaction<T>(db: Database, fn: () => T): T {
  if (db.inTransaction) return fn();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
