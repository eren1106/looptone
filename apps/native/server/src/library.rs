//! The library on disk: liked songs, playlists and plays. Inputs are already checked. Each function
//! takes the connection it reads or writes; those that write run in the caller's transaction.

use std::collections::{HashMap, HashSet};

use axum::http::StatusCode;
use rusqlite::{params, Connection, OptionalExtension, Row};
use uuid::Uuid;

use crate::db::now_ms;
use crate::error::{Error, Result};
use crate::song_order::{self, SongList};
use crate::types::{
    HistoryEntry, HistoryPage, ImportedFrom, LastPlay, Named, PlayReport, Playlist,
    PlaylistSummary, SavedTrack, Track, TrackId,
};

const COVERS: usize = 4;
const DEFAULT_NAME: &str = "My playlist #";

/// Store a song so that other tables can name it. A later copy of a song can know less (artist pages
/// give no length): what is known stays.
pub fn save_track(c: &Connection, track: &Track) -> Result<()> {
    if let Some(album) = &track.album {
        c.prepare_cached(
            "INSERT INTO albums (id, name) VALUES (?1, ?2)
             ON CONFLICT (id) DO UPDATE SET name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE name END",
        )?
        .execute([&album.id, &album.name])?;
    }
    c.prepare_cached(
        "INSERT INTO tracks (track_id, title, album_id, duration_ms, artwork_url, kind)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (track_id) DO UPDATE SET
           title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE title END,
           album_id = coalesce(excluded.album_id, album_id),
           duration_ms = CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE duration_ms END,
           artwork_url = CASE WHEN excluded.artwork_url <> '' THEN excluded.artwork_url ELSE artwork_url END,
           kind = excluded.kind",
    )?
    .execute(params![
        track.id,
        track.title,
        track.album.as_ref().map(|a| &a.id),
        track.duration_ms,
        track.artwork_url,
        track.kind,
    ])?;
    if track.artists.is_empty() {
        return Ok(());
    }
    c.prepare_cached("DELETE FROM track_artists WHERE track_id = ?1")?.execute([&track.id])?;
    for (position, artist) in track.artists.iter().enumerate() {
        let id = Some(&artist.id).filter(|id| !id.is_empty());
        if let Some(id) = id {
            c.prepare_cached(
                "INSERT INTO artists (id, name) VALUES (?1, ?2)
                 ON CONFLICT (id) DO UPDATE SET name = excluded.name",
            )?
            .execute([id, &artist.name])?;
        }
        c.prepare_cached(
            "INSERT INTO track_artists (track_id, position, artist_id, name) VALUES (?1, ?2, ?3, ?4)",
        )?
        .execute(params![track.id, position, id, artist.name])?;
    }
    Ok(())
}

pub fn save_tracks(c: &Connection, tracks: &[Track]) -> Result<()> {
    tracks.iter().try_for_each(|track| save_track(c, track))
}

/// Every row a cached query gives.
pub fn all<T>(
    c: &Connection,
    sql: &str,
    params: impl rusqlite::Params,
    row: impl FnMut(&Row<'_>) -> rusqlite::Result<T>,
) -> Result<Vec<T>> {
    let mut statement = c.prepare_cached(sql)?;
    let rows = statement.query_map(params, row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The first row of a cached query, or None.
pub fn first<T>(
    c: &Connection,
    sql: &str,
    params: impl rusqlite::Params,
    row: impl FnOnce(&Row<'_>) -> rusqlite::Result<T>,
) -> Result<Option<T>> {
    Ok(c.prepare_cached(sql)?.query_row(params, row).optional()?)
}

/// The stored songs of `ids` by id. Unknown ids are left out.
pub fn tracks_by_id<'a>(
    c: &Connection,
    ids: impl IntoIterator<Item = &'a TrackId>,
) -> Result<HashMap<TrackId, Track>> {
    let ids = serde_json::to_string(&ids.into_iter().collect::<HashSet<_>>())?;
    let mut artists: HashMap<TrackId, Vec<Named>> = HashMap::new();
    let credits = all(
        c,
        "SELECT track_id, artist_id, name FROM track_artists
         WHERE track_id IN (SELECT value FROM json_each(?1)) ORDER BY track_id, position",
        [&ids],
        |r| {
            Ok((
                r.get(0)?,
                Named { id: r.get::<_, Option<_>>(1)?.unwrap_or_default(), name: r.get(2)? },
            ))
        },
    )?;
    for (id, artist) in credits {
        artists.entry(id).or_default().push(artist);
    }
    let tracks = all(
        c,
        "SELECT t.track_id, t.title, t.album_id, a.name, t.duration_ms, t.artwork_url, t.kind
         FROM tracks t LEFT JOIN albums a ON a.id = t.album_id
         WHERE t.track_id IN (SELECT value FROM json_each(?1))",
        [&ids],
        |r| {
            let id: TrackId = r.get(0)?;
            let album: Option<String> = r.get(2)?;
            let album = match album {
                Some(id) => Some(Named { id, name: r.get::<_, Option<_>>(3)?.unwrap_or_default() }),
                None => None,
            };
            Ok(Track {
                artists: artists.remove(&id).unwrap_or_default(),
                id,
                title: r.get(1)?,
                album,
                duration_ms: r.get(4)?,
                artwork_url: r.get(5)?,
                kind: r.get(6)?,
            })
        },
    )?;
    Ok(tracks.into_iter().map(|t| (t.id.clone(), t)).collect())
}

/// The stored songs of `ids`, in the same order. Unknown ids are left out.
pub fn tracks(c: &Connection, ids: &[TrackId]) -> Result<Vec<Track>> {
    let found = tracks_by_id(c, ids)?;
    Ok(ids.iter().filter_map(|id| found.get(id).cloned()).collect())
}

pub fn track(c: &Connection, id: &TrackId) -> Result<Option<Track>> {
    Ok(tracks_by_id(c, [id])?.remove(id))
}

/// The songs of Liked songs, Downloaded or Local files, from top to bottom.
pub fn list_songs(c: &Connection, list: SongList) -> Result<Vec<SavedTrack>> {
    saved(c, song_order::songs(c, list)?)
}

/// Pair each id with its song and its time, in order.
fn saved(c: &Connection, rows: Vec<(TrackId, i64)>) -> Result<Vec<SavedTrack>> {
    let found = tracks_by_id(c, rows.iter().map(|(id, _)| id))?;
    let track = |(id, added_at)| Some(SavedTrack { track: found.get(&id)?.clone(), added_at });
    Ok(rows.into_iter().filter_map(track).collect())
}

pub fn likes(c: &Connection) -> Result<Vec<SavedTrack>> {
    list_songs(c, SongList::Liked)
}

/// What the owner said about a song: 'like', 'dislike' ("Not for me") or 'import'. Saying it again
/// keeps the first date, and answers false.
fn mark(c: &Connection, id: &TrackId, kind: &str, at: i64) -> Result<bool> {
    let new = c
        .prepare_cached(
            "INSERT INTO feedback (track_id, kind, at) VALUES (?1, ?2, ?3)
             ON CONFLICT (track_id, kind) DO NOTHING",
        )?
        .execute(params![id, kind, at])?;
    Ok(new > 0)
}

fn unmark(c: &Connection, id: &TrackId, kind: &str) -> Result<()> {
    c.prepare_cached("DELETE FROM feedback WHERE track_id = ?1 AND kind = ?2")?
        .execute(params![id, kind])?;
    Ok(())
}

/// Like a song. Liking it again keeps the first date and its place. `liked_at` is an undo: the song
/// gets back the date and the place it had.
pub fn like(c: &Connection, song: &Track, liked_at: Option<i64>) -> Result<SavedTrack> {
    save_track(c, song)?;
    let at = liked_at.unwrap_or_else(now_ms);
    if mark(c, &song.id, "like", at)? && liked_at.is_none() {
        song_order::forget(c, SongList::Liked, &song.id)?;
    }
    let sql = "SELECT at FROM feedback WHERE track_id = ?1 AND kind = 'like'";
    let added_at = first(c, sql, [&song.id], |r| r.get(0))?.unwrap_or(at);
    let track = track(c, &song.id)?.ok_or_else(|| Error::failed("The song was not saved"))?;
    Ok(SavedTrack { track, added_at })
}

pub fn unlike(c: &Connection, id: &TrackId) -> Result<()> {
    unmark(c, id, "like")
}

pub fn dislike(c: &Connection, song: &Track, at: i64) -> Result<()> {
    save_track(c, song)?;
    mark(c, &song.id, "dislike", at)?;
    Ok(())
}

pub fn undislike(c: &Connection, id: &TrackId) -> Result<()> {
    unmark(c, id, "dislike")
}

/// A playlist slot: which song, and when it went in.
type Entry = (TrackId, i64);

/// What a playlist's summary needs of each song: its id, length and picture.
type Slot = (TrackId, i64, String);

const PLAYLIST: &str =
    "SELECT id, name, imported_from, imported_at, created_at, updated_at FROM playlists";

/// A row of PLAYLIST, without the songs.
fn empty_summary(r: &Row<'_>) -> rusqlite::Result<PlaylistSummary> {
    let from: Option<String> = r.get(2)?;
    let at: Option<i64> = r.get(3)?;
    Ok(PlaylistSummary {
        id: r.get(0)?,
        name: r.get(1)?,
        track_ids: Vec::new(),
        duration_ms: 0,
        covers: Vec::new(),
        imported_from: from.zip(at).map(|(youtube_playlist_id, imported_at)| ImportedFrom {
            youtube_playlist_id,
            imported_at,
        }),
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
    })
}

fn add_song(summary: &mut PlaylistSummary, (id, duration_ms, artwork_url): Slot) {
    summary.track_ids.push(id);
    summary.duration_ms += duration_ms;
    if summary.covers.len() < COVERS
        && !artwork_url.is_empty()
        && !summary.covers.contains(&artwork_url)
    {
        summary.covers.push(artwork_url);
    }
}

/// Every playlist, the newest first.
pub fn playlists(c: &Connection) -> Result<Vec<PlaylistSummary>> {
    let sql = format!("{PLAYLIST} ORDER BY created_at DESC, rowid DESC");
    let mut out = all(c, &sql, [], empty_summary)?;
    let places: HashMap<_, _> = out.iter().enumerate().map(|(i, p)| (p.id.clone(), i)).collect();
    let mut statement = c.prepare_cached(
        "SELECT pt.playlist_id, pt.track_id, t.duration_ms, t.artwork_url
         FROM playlist_tracks pt JOIN tracks t ON t.track_id = pt.track_id
         ORDER BY pt.playlist_id, pt.position",
    )?;
    let mut rows = statement.query([])?;
    while let Some(r) = rows.next()? {
        if let Some(place) = places.get(r.get_ref(0)?.as_str()?) {
            add_song(&mut out[*place], (r.get(1)?, r.get(2)?, r.get(3)?));
        }
    }
    Ok(out)
}

fn entries(c: &Connection, id: &str) -> Result<Vec<Entry>> {
    let sql =
        "SELECT track_id, added_at FROM playlist_tracks WHERE playlist_id = ?1 ORDER BY position";
    all(c, sql, [id], |r| Ok((r.get(0)?, r.get(1)?)))
}

fn no_playlist() -> Error {
    Error::missing("No such playlist")
}

pub fn playlist(c: &Connection, id: &str) -> Result<Playlist> {
    let summary = first(c, &format!("{PLAYLIST} WHERE id = ?1"), [id], empty_summary)?;
    let mut summary = summary.ok_or_else(no_playlist)?;
    let tracks = saved(c, entries(c, id)?)?;
    for SavedTrack { track: t, .. } in &tracks {
        add_song(&mut summary, (t.id.clone(), t.duration_ms, t.artwork_url.clone()));
    }
    Ok(Playlist { summary, tracks })
}

/// Store `after` where `before` is stored, writing only the positions that differ.
fn write_entries(
    c: &Connection,
    id: &str,
    before: &[Entry],
    after: &[Entry],
    now: i64,
) -> Result<()> {
    let longest = before.len().max(after.len());
    let same = |i: &usize| before.get(*i) == after.get(*i);
    let from = (0..longest).find(|i| !same(i)).unwrap_or(longest);
    let to = (from..longest).rev().find(|i| !same(i)).map_or(from, |i| i + 1);
    c.prepare_cached(
        "DELETE FROM playlist_tracks WHERE playlist_id = ?1 AND position >= ?2 AND position < ?3",
    )?
    .execute(params![id, from, to])?;
    let mut insert = c.prepare_cached(
        "INSERT INTO playlist_tracks (playlist_id, position, track_id, added_at) VALUES (?1, ?2, ?3, ?4)",
    )?;
    for (position, (track_id, added_at)) in after.iter().enumerate().take(to).skip(from) {
        insert.execute(params![id, position, track_id, added_at])?;
    }
    c.prepare_cached("UPDATE playlists SET updated_at = ?2 WHERE id = ?1")?
        .execute(params![id, now])?;
    Ok(())
}

/// Put `songs` into `list` at `position` (default: the end), leaving out those already in it.
fn insert_new(list: &[Entry], songs: &[Track], at: i64, position: Option<usize>) -> Vec<Entry> {
    let mut seen: HashSet<&TrackId> = list.iter().map(|(id, _)| id).collect();
    let fresh = songs.iter().filter(|t| seen.insert(&t.id)).map(|t| (t.id.clone(), at));
    let position = position.unwrap_or(list.len()).min(list.len());
    let mut out = list[..position].to_vec();
    out.extend(fresh);
    out.extend_from_slice(&list[position..]);
    out
}

/// Change a playlist's songs. `change` gives None when the edit no longer fits the playlist.
fn edit(
    c: &Connection,
    id: &str,
    now: i64,
    change: impl FnOnce(&[Entry]) -> Option<Vec<Entry>>,
) -> Result<Playlist> {
    let exists = first(c, "SELECT 1 FROM playlists WHERE id = ?1", [id], |_| Ok(()))?;
    exists.ok_or_else(no_playlist)?;
    let before = entries(c, id)?;
    let after = change(&before).ok_or_else(|| {
        Error::Refused(
            StatusCode::CONFLICT,
            "The playlist changed. Reload it and try again.".into(),
        )
    })?;
    write_entries(c, id, &before, &after, now)?;
    playlist(c, id)
}

/// "My playlist #3", with the first number that is free from the count of playlists on.
fn default_name(c: &Connection) -> Result<String> {
    let names: HashSet<String> =
        all(c, "SELECT name FROM playlists", [], |r| r.get(0))?.into_iter().collect();
    // Counts every playlist, those that share a name too.
    let count: usize = c.query_row("SELECT count(*) FROM playlists", [], |r| r.get(0))?;
    let mut numbers = (count + 1..).map(|n| format!("{DEFAULT_NAME}{n}"));
    Ok(numbers.find(|name| !names.contains(name)).unwrap_or_default())
}

pub fn create_playlist(
    c: &Connection,
    name: Option<&str>,
    songs: &[Track],
    imported_from: Option<&str>,
    now: i64,
) -> Result<Playlist> {
    let id = Uuid::new_v4().to_string();
    let name = match name {
        Some(name) => name.to_owned(),
        None => default_name(c)?,
    };
    c.prepare_cached(
        "INSERT INTO playlists (id, name, imported_from, imported_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
    )?
    .execute(params![id, name, imported_from, imported_from.map(|_| now), now])?;
    save_tracks(c, songs)?;
    write_entries(c, &id, &[], &insert_new(&[], songs, now, None), now)?;
    playlist(c, &id)
}

/// Save a YouTube playlist as a new playlist. Each song also counts as a weak like for
/// recommendations; it does not appear in Liked songs.
pub fn import_playlist(
    c: &Connection,
    name: &str,
    songs: &[Track],
    youtube_playlist_id: &str,
    now: i64,
) -> Result<Playlist> {
    let playlist = create_playlist(c, Some(name), songs, Some(youtube_playlist_id), now)?;
    songs.iter().try_for_each(|song| mark(c, &song.id, "import", now).map(drop))?;
    Ok(playlist)
}

pub fn rename_playlist(c: &Connection, id: &str, name: &str, now: i64) -> Result<Playlist> {
    c.prepare_cached("UPDATE playlists SET name = ?2, updated_at = ?3 WHERE id = ?1")?
        .execute(params![id, name, now])?;
    playlist(c, id)
}

pub fn delete_playlist(c: &Connection, id: &str) -> Result<()> {
    c.prepare_cached("DELETE FROM playlists WHERE id = ?1")?.execute([id])?;
    Ok(())
}

/// Add songs at `position` (default: the end). Songs already in the playlist are left out.
pub fn add_tracks(
    c: &Connection,
    id: &str,
    songs: &[Track],
    position: Option<usize>,
    added_at: Option<i64>,
    now: i64,
) -> Result<Playlist> {
    save_tracks(c, songs)?;
    edit(c, id, now, |list| Some(insert_new(list, songs, added_at.unwrap_or(now), position)))
}

/// Remove the song at `position`, if it is still `song`.
pub fn remove_track(
    c: &Connection,
    id: &str,
    position: usize,
    song: &TrackId,
    now: i64,
) -> Result<Playlist> {
    edit(c, id, now, |list| {
        let mut list = list.to_vec();
        (list.get(position)?.0 == *song).then(|| list.remove(position))?;
        Some(list)
    })
}

/// Move the song at `from` to `to`, if it is still `song`.
pub fn move_track(
    c: &Connection,
    id: &str,
    from: usize,
    to: usize,
    song: &TrackId,
    now: i64,
) -> Result<Playlist> {
    edit(c, id, now, |list| {
        let mut list = list.to_vec();
        let entry = (list.get(from)?.0 == *song && to < list.len()).then(|| list.remove(from))?;
        list.insert(to, entry);
        Some(list)
    })
}

/// Create or update the play `id`. A report can arrive twice or late: the last one wins, and the
/// listened time and "ended" only grow.
pub fn record_play(c: &Connection, id: &str, report: &PlayReport) -> Result<()> {
    save_track(c, &report.track)?;
    c.prepare_cached(
        "INSERT INTO plays (id, track_id, played_at, ms_listened, position_ms, ended)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (id) DO UPDATE SET
           ms_listened = max(ms_listened, excluded.ms_listened),
           position_ms = excluded.position_ms,
           ended = max(ended, excluded.ended)",
    )?
    .execute(params![
        id,
        report.track.id,
        report.played_at,
        report.ms_listened,
        report.position_ms,
        report.ended,
    ])?;
    Ok(())
}

/// Plays newest first, `limit` at a time, started before `before`. Plays that started in the same
/// millisecond stay on one page, over the limit if need be: the next page starts by time.
pub fn history(c: &Connection, limit: usize, before: i64) -> Result<HistoryPage> {
    let rows = all(
        c,
        "SELECT id, track_id, played_at, ms_listened, ended FROM plays
         WHERE played_at < ?1 AND played_at >= coalesce(
           (SELECT played_at FROM plays WHERE played_at < ?1
            ORDER BY played_at DESC LIMIT 1 OFFSET ?2 - 1), 0)
         ORDER BY played_at DESC, id DESC",
        params![before, limit],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    let rows: Vec<(String, TrackId, i64, i64, bool)> = rows;
    let found = tracks_by_id(c, rows.iter().map(|r| &r.1))?;
    let last = rows.last().map_or(0, |r| r.2);
    let older = first(c, "SELECT 1 FROM plays WHERE played_at < ?1 LIMIT 1", [last], |_| Ok(()))?;
    let entry = |(id, track_id, played_at, ms_listened, ended)| {
        let track = found.get(&track_id)?.clone();
        Some(HistoryEntry { id, track, played_at, ms_listened, ended })
    };
    Ok(HistoryPage {
        entries: rows.into_iter().filter_map(entry).collect(),
        next: older.map(|()| last),
    })
}

/// Different songs, the most recently played first.
pub fn recent(c: &Connection, limit: usize) -> Result<Vec<Track>> {
    let sql = "SELECT track_id FROM plays GROUP BY track_id ORDER BY max(played_at) DESC LIMIT ?1";
    let ids: Vec<TrackId> = all(c, sql, [limit], |r| r.get(0))?;
    tracks(c, &ids)
}

pub fn last_play(c: &Connection) -> Result<Option<LastPlay>> {
    let sql = "SELECT track_id, played_at, position_ms FROM plays ORDER BY played_at DESC, id DESC LIMIT 1";
    let row = first(c, sql, [], |r| Ok((r.get::<_, TrackId>(0)?, r.get(1)?, r.get(2)?)))?;
    let Some((id, played_at, position_ms)) = row else {
        return Ok(None);
    };
    Ok(track(c, &id)?.map(|track| LastPlay { track, played_at, position_ms }))
}

/// A value the server keeps between runs, by name.
pub fn setting(c: &Connection, key: &str) -> Result<Option<String>> {
    first(c, "SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0))
}

pub fn put_setting(c: &Connection, key: &str, value: &str) -> Result<()> {
    c.prepare_cached(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    )?
    .execute([key, value])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use crate::testing::{id, song, Dice};

    fn report(track: Track, played_at: i64, ms_listened: i64, ended: bool) -> PlayReport {
        PlayReport { track, played_at, ms_listened, position_ms: ms_listened, ended }
    }
    fn ids(playlist: &Playlist) -> Vec<TrackId> {
        playlist.tracks.iter().map(|t| t.track.id.clone()).collect()
    }
    fn status(e: Error) -> u16 {
        match e {
            Error::Refused(status, _) => status.as_u16(),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_later_copy_of_a_song_adds_what_it_knows_and_erases_nothing() {
        let db = Db::in_memory();
        let album = Named { id: "MPRE1".into(), name: "Mock Album".into() };
        let whole = Track { album: Some(album), ..song(1, "Mock Artist") };
        let thin = Track {
            title: "".into(),
            artists: vec![],
            album: None,
            duration_ms: 0,
            artwork_url: "".into(),
            ..song(1, "")
        };
        let renamed = Track { title: "New Title".into(), ..whole.clone() };
        db.write(|c| {
            save_tracks(c, &[whole.clone(), thin])?;
            assert_eq!(track(c, &id(1))?, Some(whole));
            save_track(c, &renamed)?;
            assert_eq!(track(c, &id(1))?, Some(renamed));
            assert_eq!(tracks(c, &[id(9), id(1), id(1)])?.len(), 2);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn likes_list_newest_first_and_keep_their_first_date() {
        let db = Db::in_memory();
        db.write(|c| {
            like(c, &song(1, "A"), Some(10))?;
            like(c, &song(2, "B"), Some(20))?;
            assert_eq!(like(c, &song(1, "A"), None)?.added_at, 10);
            let order = |c: &Connection| {
                Ok::<_, Error>(likes(c)?.into_iter().map(|l| l.track.id).collect::<Vec<_>>())
            };
            assert_eq!(order(c)?, [id(2), id(1)]);
            unlike(c, &id(2))?;
            assert_eq!(order(c)?, [id(1)]);
            dislike(c, &song(3, "C"), 40)?;
            assert_eq!(order(c)?, [id(1)]);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn playlists_have_names_covers_and_an_order() {
        let db = Db::in_memory();
        db.write(|c| {
            create_playlist(c, Some("My playlist #2"), &[], None, 5)?;
            let mut songs: Vec<_> = (1..=6).map(|n| song(n, "A")).collect();
            songs[1].artwork_url = songs[0].artwork_url.clone();
            songs.push(songs[0].clone());
            create_playlist(c, None, &songs, None, 5)?;
            let list = playlists(c)?;
            assert_eq!(
                list.iter().map(|p| &p.name).collect::<Vec<_>>(),
                ["My playlist #3", "My playlist #2"]
            );
            assert_eq!((list[0].track_ids.len(), list[0].duration_ms), (6, 1_200_000));
            let covers = [1, 3, 4, 5].map(|n| format!("https://img.test/{n}.jpg"));
            assert_eq!(list[0].covers, covers);
            assert_eq!(playlist(c, &list[0].id)?.summary, list[0]);
            delete_playlist(c, &list[0].id)?;
            assert_eq!(playlists(c)?.len(), 1);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn an_import_remembers_its_source_and_likes_nothing() {
        let db = Db::in_memory();
        db.write(|c| {
            let saved = import_playlist(c, "Mock List", &[song(1, "A")], "PLmock", 7)?;
            let from = ImportedFrom { youtube_playlist_id: "PLmock".into(), imported_at: 7 };
            assert_eq!(saved.summary.imported_from, Some(from));
            assert!(likes(c)?.is_empty());
            let marks: String = c.query_row("SELECT kind FROM feedback", [], |r| r.get(0))?;
            assert_eq!(marks, "import");
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn an_edit_of_a_missing_or_changed_playlist_is_refused() {
        let db = Db::in_memory();
        let missing = db.write(|c| add_tracks(c, "gone", &[song(1, "A")], None, None, 1));
        assert_eq!(status(missing.unwrap_err()), 404);
        assert_eq!(db.read(|c| track(c, &id(1))).unwrap(), None);
        assert_eq!(status(db.write(|c| rename_playlist(c, "gone", "x", 1)).unwrap_err()), 404);
        let list =
            db.write(|c| create_playlist(c, None, &[song(1, "A"), song(2, "A")], None, 1)).unwrap();
        let list = list.summary.id;
        for refused in [
            db.write(|c| remove_track(c, &list, 0, &id(2), 2)),
            db.write(|c| remove_track(c, &list, 5, &id(1), 2)),
            db.write(|c| move_track(c, &list, 0, 2, &id(1), 2)),
        ] {
            assert_eq!(status(refused.unwrap_err()), 409);
        }
    }

    /// Each edit writes only the rows that change, so check every result against a plain list.
    #[test]
    fn any_run_of_edits_leaves_the_playlist_a_plain_list_would_give() {
        let db = Db::in_memory();
        let mut dice = Dice(7);
        let list = db.write(|c| create_playlist(c, None, &[], None, 0)).unwrap().summary.id;
        let mut model: Vec<TrackId> = Vec::new();
        for step in 0..600 {
            let at = dice.roll(model.len() + 1);
            let result = if model.is_empty() || dice.roll(5) < 2 {
                let songs: Vec<_> = (0..dice.roll(4)).map(|_| song(dice.roll(40), "A")).collect();
                let position = (dice.roll(3) > 0).then_some(at);
                let mut to = position.unwrap_or(model.len());
                for s in &songs {
                    if !model.contains(&s.id) {
                        model.insert(to, s.id.clone());
                        to += 1;
                    }
                }
                db.write(|c| add_tracks(c, &list, &songs, position, None, step))
            } else {
                let from = at.min(model.len() - 1);
                let moved = model.remove(from);
                if dice.roll(2) == 0 {
                    db.write(|c| remove_track(c, &list, from, &moved, step))
                } else {
                    let to = dice.roll(model.len() + 1);
                    model.insert(to, moved.clone());
                    db.write(|c| move_track(c, &list, from, to, &moved, step))
                }
            };
            assert_eq!(ids(&result.unwrap()), model, "step {step}");
            let sql = "SELECT count(*), coalesce(max(position) + 1, 0) FROM playlist_tracks";
            let rows: (usize, usize) =
                db.read(|c| Ok(c.query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?)))?)).unwrap();
            assert_eq!(rows, (model.len(), model.len()), "step {step}");
        }
    }

    #[test]
    fn reports_of_one_listen_make_one_play_that_only_grows() {
        let db = Db::in_memory();
        db.write(|c| {
            assert_eq!(last_play(c)?, None);
            record_play(c, "play-0001", &report(song(1, "A"), 5, 90_000, true))?;
            let late = PlayReport { position_ms: 3, ..report(song(1, "A"), 5, 40_000, false) };
            record_play(c, "play-0001", &late)?;
            let page = history(c, 10, i64::MAX)?;
            assert_eq!(
                (page.entries.len(), page.entries[0].ms_listened, page.entries[0].ended),
                (1, 90_000, true)
            );
            assert_eq!(last_play(c)?.unwrap().position_ms, 3);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn paging_through_history_shows_every_play_once_also_those_of_one_moment() {
        let db = Db::in_memory();
        let mut dice = Dice(3);
        let times: Vec<i64> = (0..60).map(|_| dice.roll(12) as i64).collect();
        db.write(|c| {
            for (n, at) in times.iter().enumerate() {
                record_play(c, &format!("play-{n:04}"), &report(song(n % 7, "A"), *at, 1, false))?;
            }
            for limit in [1, 4, 59, 200] {
                let mut seen = Vec::new();
                let mut before = Some(i64::MAX);
                while let Some(at) = before {
                    let page = history(c, limit, at)?;
                    seen.extend(page.entries.into_iter().map(|e| (e.played_at, e.id)));
                    before = page.next;
                }
                assert_eq!(seen.len(), 60, "limit {limit}");
                assert!(seen.windows(2).all(|w| w[0].0 >= w[1].0));
                assert_eq!(seen.iter().map(|(_, id)| id).collect::<HashSet<_>>().len(), 60);
            }
            assert_eq!(recent(c, 5)?.len(), 5);
            Ok(())
        })
        .unwrap();
    }
}
