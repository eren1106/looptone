//! The library's database file: where it lives, its schema, and how it is read and written.

use std::env;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ToSql, ToSqlOutput, ValueRef};
use rusqlite::{Connection, TransactionBehavior};

use crate::error::{Error, Result};
use crate::types::{TrackId, TrackKind};

/// The folder that holds the library: LOOPTONE_DATA_DIR, else the platform's app data folder.
pub fn data_dir() -> PathBuf {
    let home = env::home_dir().unwrap_or_default();
    data_dir_in(|name| env::var_os(name).filter(|value| !value.is_empty()), &home)
}

fn data_dir_in(var: impl Fn(&str) -> Option<OsString>, home: &Path) -> PathBuf {
    if let Some(dir) = var("LOOPTONE_DATA_DIR") {
        return dir.into();
    }
    let folder = |name: &str, or: &[&str]| {
        var(name).map_or_else(
            || or.iter().fold(home.to_owned(), |path, part| path.join(part)),
            PathBuf::from,
        )
    };
    if cfg!(windows) {
        folder("APPDATA", &["AppData", "Roaming"]).join("Looptone")
    } else if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support").join("Looptone")
    } else {
        folder("XDG_DATA_HOME", &[".local", "share"]).join("looptone")
    }
}

/// The time as the library stores it: milliseconds since 1970.
pub fn now_ms() -> i64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    since.as_millis() as i64
}

/// One entry per schema version: entry N moves a database from version N to N + 1.
/// Append new entries; never edit one that has shipped.
const MIGRATIONS: [&str; 10] = [
    "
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
  ",
    // 'import': a song came in with an imported playlist, a weak like for recommendations.
    // SQLite cannot change a CHECK constraint, so the table is copied.
    "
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
  ",
    // One name for a song everywhere: track_id holds a YouTube video id or a local file's id.
    // RENAME COLUMN also rewrites the foreign keys and indexes that name the column.
    "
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
  ",
    // Downloads become a queue that survives a restart: a row is a song the user asked to download.
    // path (a file name in the downloads folder), bytes and saved_at are set once the whole file is
    // in place, never before. failure says why the last try failed.
    "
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
  ",
    // Songs found in the user's music folders. Each file is a track whose id is \"local:\" and a hash
    // of its path, so likes and playlists find it again after a rescan. bytes and modified_at let a
    // rescan skip files that did not change. found_at is when the song first showed up.
    "
  CREATE TABLE local_files (
    track_id TEXT PRIMARY KEY REFERENCES tracks (track_id),
    path TEXT NOT NULL UNIQUE,
    folder TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    modified_at INTEGER NOT NULL,
    found_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX local_files_found ON local_files (found_at);
  ",
    // LRCLIB's answer per song: record is its JSON (instrumental, plainLyrics, syncedLyrics), or null
    // when LRCLIB had none at checked_at. No foreign key: a song can show lyrics before it is saved.
    "
  CREATE TABLE lyrics (
    track_id TEXT PRIMARY KEY,
    record TEXT,
    checked_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  ",
    // Home's mixes, one row per kind.
    "
  CREATE TABLE mixes (
    slot TEXT PRIMARY KEY,
    built_for TEXT NOT NULL,
    record TEXT NOT NULL
  ) WITHOUT ROWID;
  ",
    // Home no longer shows mixes.
    "DROP TABLE mixes;",
    // The order the user gave Liked songs, Downloaded and Local files. The highest place is on top. A
    // song without a place came in after the last move, and goes above all that have one.
    "
  CREATE TABLE song_order (
    list TEXT NOT NULL CHECK (list IN ('liked', 'downloaded', 'local')),
    track_id TEXT NOT NULL REFERENCES tracks (track_id),
    place INTEGER NOT NULL,
    PRIMARY KEY (list, track_id)
  ) WITHOUT ROWID;
  ",
    // Keep original YouTube entry IDs separate from playable tracks (which may be substituted).
    "
  CREATE TABLE playlist_import_tracks (
    playlist_id TEXT NOT NULL REFERENCES playlists (id) ON DELETE CASCADE,
    source_video_id TEXT NOT NULL,
    track_id TEXT NOT NULL REFERENCES tracks (track_id),
    source_position INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, source_video_id, source_position)
  ) WITHOUT ROWID;
  CREATE INDEX playlist_import_track ON playlist_import_tracks (playlist_id, track_id);
  ",
];

pub struct Db(Mutex<Connection>);

impl Db {
    /// Open (or create) the database at `path` and bring its schema up to date.
    pub fn open(path: &Path) -> Result<Db> {
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder)?;
        }
        Db::ready(Connection::open(path)?)
    }

    #[cfg(test)]
    pub fn in_memory() -> Db {
        Db::ready(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn ready(mut conn: Connection) -> Result<Db> {
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
        )?;
        conn.set_prepared_statement_cache_capacity(64);
        migrate(&mut conn)?;
        Ok(Db(Mutex::new(conn)))
    }

    fn lock(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn read<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        f(&self.lock())
    }

    /// Run `f` in one write transaction: all it writes is kept, or none when it fails.
    pub fn write<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let mut conn = self.lock();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = f(&tx)?;
        tx.commit()?;
        Ok(value)
    }
}

fn schema_version(conn: &Connection) -> Result<usize> {
    Ok(conn.query_row("PRAGMA user_version", [], |row| row.get::<_, u32>(0))? as usize)
}

/// Apply each missing migration with its version bump in one transaction. The version is read again
/// under the write lock, so a second server starting at the same moment skips what the first applied.
fn migrate(conn: &mut Connection) -> Result<()> {
    let found = schema_version(conn)?;
    if found > MIGRATIONS.len() {
        return Err(Error::failed(format!(
            "The database has schema {found}, but this Looptone knows only up to {}. Update Looptone.",
            MIGRATIONS.len()
        )));
    }
    for (version, sql) in MIGRATIONS.iter().enumerate().skip(found) {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if schema_version(&tx)? == version {
            tx.execute_batch(sql)?;
            tx.execute_batch(&format!("PRAGMA user_version = {}", version + 1))?;
        }
        tx.commit()?;
    }
    Ok(())
}

impl ToSql for TrackId {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        Ok(self.as_str().into())
    }
}

impl FromSql for TrackId {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<TrackId> {
        value.as_str().map(TrackId::stored)
    }
}

impl ToSql for TrackKind {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        Ok(self.as_str().into())
    }
}

impl FromSql for TrackKind {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<TrackKind> {
        TrackKind::parse(value.as_str()?).ok_or(FromSqlError::InvalidType)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_data_folder_can_be_set_and_has_a_default() {
        let home = Path::new("home");
        let set = |name: &str| (name == "LOOPTONE_DATA_DIR").then(|| "elsewhere".into());
        assert_eq!(data_dir_in(set, home), Path::new("elsewhere"));
        assert!(data_dir_in(|_| None, home).starts_with(home));
    }

    #[test]
    fn an_old_library_is_brought_up_to_date_and_keeps_its_songs() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(MIGRATIONS[0]).unwrap();
        conn.execute_batch(
            "PRAGMA user_version = 1;
             INSERT INTO tracks VALUES ('jNQXAC9IVRw', 'Mock Song', NULL, 1000, '', 'official-audio');
             INSERT INTO feedback VALUES ('jNQXAC9IVRw', 'like', 5);
             INSERT INTO downloads VALUES ('jNQXAC9IVRw', 'a.webm', 7, 9);",
        )
        .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), MIGRATIONS.len());
        let kept: (String, i64) = conn
            .query_row(
                "SELECT path, requested_at FROM downloads JOIN feedback USING (track_id)",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(kept, ("a.webm".into(), 9));
    }

    #[test]
    fn a_library_from_a_newer_looptone_is_left_alone() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA user_version = 99").unwrap();
        let message = Db::ready(conn).err().unwrap().message().to_owned();
        assert!(message.contains("schema 99") && message.contains("Update Looptone"), "{message}");
    }

    #[test]
    fn a_failed_write_leaves_nothing_behind() {
        let db = Db::in_memory();
        let failed = db.write(|c| {
            c.execute("INSERT INTO settings VALUES ('a', 'b')", [])?;
            Err::<(), _>(Error::failed("no"))
        });
        assert_eq!(failed, Err(Error::failed("no")));
        let left: i64 = db
            .read(|c| Ok(c.query_row("SELECT count(*) FROM settings", [], |r| r.get(0))?))
            .unwrap();
        assert_eq!(left, 0);
    }
}
