//! Songs in the owner's own music folders. A scan walks each folder, reads the tags of every audio
//! file, and keeps the library in step with the folders: new files are added, changed files are read
//! again, and files that are gone are dropped.

use std::collections::{HashMap, HashSet};
use std::fs::{self, Metadata};
use std::panic::catch_unwind;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::UNIX_EPOCH;

use axum::http::StatusCode;
use lofty::config::ParseOptions;
use lofty::file::{AudioFile, TaggedFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag};
use rusqlite::params;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::db::{now_ms, Db};
use crate::error::{Error, Result};
use crate::files::extension;
use crate::jobs::lock;
use crate::library::{all, first, list_songs, put_setting, save_track, setting};
use crate::song_order::{self, SongList};
use crate::types::{Named, SavedTrack, Track, TrackId, TrackKind};

/// The audio files a scan picks up.
const AUDIO: [&str; 7] = ["mp3", "m4a", "aac", "flac", "ogg", "opus", "wav"];
/// Files read at once: a disk and a virus scanner answer a few at a time faster than one by one.
const READERS: usize = 4;
const MAX_FOLDERS: usize = 20;

const FOLDERS: &str = "music_folders";
const LAST_SCAN: &str = "last_scan";

/// The same file always gets the same id. Windows ignores letter case, so there it doesn't count.
fn path_key(path: &Path) -> String {
    let path = path.to_string_lossy();
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.into_owned()
    }
}

fn hash16(text: &str) -> String {
    Sha256::digest(text)[..8].iter().map(|byte| format!("{byte:02x}")).collect()
}

fn local_id(path: &Path) -> TrackId {
    TrackId::local(&hash16(&path_key(path)))
}

/// A full path without ".", ".." or a separator at its end.
fn full_path(raw: &str) -> Option<PathBuf> {
    let path = Path::new(raw);
    let mut full = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                full.pop();
            }
            part => full.push(part),
        }
    }
    path.is_absolute().then_some(full)
}

/// Music folders from the page: full paths of folders that exist on this computer, each once. The
/// error is what to tell the user about the first one that is not.
pub fn parse_folders(value: &Value) -> Result<Vec<String>> {
    let refuse = |why: String| Error::Refused(StatusCode::BAD_REQUEST, why);
    let list = value.as_array().filter(|list| list.len() <= MAX_FOLDERS);
    let list = list.ok_or_else(|| refuse(format!("Add up to {MAX_FOLDERS} folders.")))?;
    let mut folders: Vec<String> = Vec::new();
    for item in list {
        let raw = item.as_str().unwrap_or_default().trim();
        let Some(folder) = full_path(raw).filter(|_| raw.len() <= 1000) else {
            let start: String = raw.chars().take(100).collect();
            return Err(refuse(format!(
                "\"{start}\" isn't a full path. Start it from the drive or the root, such as C:\\Songs or /home/you/Songs."
            )));
        };
        let text = folder.display().to_string();
        if !folder.is_dir() {
            return Err(refuse(format!(
                "There is no folder at {text} on the computer that runs Looptone."
            )));
        }
        if !folders.iter().any(|f| path_key(Path::new(f)) == path_key(&folder)) {
            folders.push(text);
        }
    }
    Ok(folders)
}

/// Call `found` with every audio file under `folder`. Answers with the folders that can't be read.
fn walk(folder: &Path, mut found: impl FnMut(PathBuf, &Metadata)) -> Vec<PathBuf> {
    let mut unread = Vec::new();
    // Each linked folder is walked once: links can go in circles.
    let mut linked: HashSet<PathBuf> = fs::canonicalize(folder).into_iter().collect();
    let mut waiting = vec![folder.to_owned()];
    while let Some(folder) = waiting.pop() {
        let Ok(entries) = fs::read_dir(&folder) else {
            unread.push(folder);
            continue;
        };
        for entry in entries {
            let Ok((entry, kind)) = entry.and_then(|e| e.file_type().map(|kind| (e, kind))) else {
                // The drive went away halfway.
                unread.push(folder.clone());
                break;
            };
            let (path, link) = (entry.path(), kind.is_symlink());
            if kind.is_dir() || (link && path.is_dir()) {
                if !link || fs::canonicalize(&path).is_ok_and(|to| linked.insert(to)) {
                    waiting.push(path);
                }
            } else if AUDIO.contains(&extension(&path).as_str()) {
                let info = if link { fs::metadata(&path) } else { entry.metadata() };
                if let Some(info) = info.ok().filter(Metadata::is_file) {
                    found(path, &info);
                }
            }
        }
    }
    unread
}

/// A file's tags, and its length when `measure`. None when it is not readable as audio.
fn read_tags(path: &Path, measure: bool) -> Option<TaggedFile> {
    let read = || {
        let options = ParseOptions::new().read_properties(measure);
        Probe::open(path).ok()?.options(options).guess_file_type().ok()?.read().ok()
    };
    // One odd file must not end a whole scan.
    catch_unwind(read).ok()?
}

/// The song in a file: its tags, or its file name when it has none.
fn read_song(path: &Path, id: TrackId, modified_at: i64) -> Track {
    let file = read_tags(path, true);
    let tags: Vec<_> =
        file.iter().flat_map(|f| f.primary_tag().into_iter().chain(f.tags())).collect();
    let texts = |key: ItemKey| -> Vec<String> {
        let texts_of = |tag: &&Tag| {
            let texts = tag.get_strings(&key).map(str::trim).filter(|text| !text.is_empty());
            texts.map(str::to_owned).collect()
        };
        tags.iter().map(texts_of).find(|texts: &Vec<_>| !texts.is_empty()).unwrap_or_default()
    };
    let text = |key| texts(key).into_iter().next();
    let mut artists = texts(ItemKey::TrackArtists);
    if artists.is_empty() {
        artists = texts(ItemKey::TrackArtist);
    }
    let album = text(ItemKey::AlbumTitle).map(|name| {
        let artist =
            text(ItemKey::AlbumArtist).or_else(|| artists.first().cloned()).unwrap_or_default();
        Named { id: format!("local-album:{}", hash16(&format!("{artist}\n{name}"))), name }
    });
    let file_name = || path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let has_cover = tags.iter().any(|tag| !tag.pictures().is_empty());
    Track {
        title: text(ItemKey::TrackTitle).unwrap_or_else(file_name),
        artists: artists.into_iter().map(|name| Named { id: String::new(), name }).collect(),
        album,
        duration_ms: file.map_or(0, |f| f.properties().duration().as_millis() as i64),
        // The modified time is in the address, so a changed cover is never served from a stale cache.
        artwork_url: if has_cover {
            format!("/api/local/{id}/cover?v={modified_at}")
        } else {
            String::new()
        },
        kind: TrackKind::LocalFile,
        id,
    }
}

/// What a picture is, from its first bytes: a tag can claim anything.
pub fn picture_type(bytes: &[u8]) -> &'static str {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [b'G', b'I', b'F', b'8', ..] => "image/gif",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
        [b'B', b'M', ..] => "image/bmp",
        _ => "image/jpeg",
    }
}

/// A file as the last scan saw it.
struct Known {
    path: String,
    bytes: i64,
    modified_at: i64,
    found_at: i64,
}

/// A file a scan has to read.
struct Unread<'a> {
    id: TrackId,
    path: PathBuf,
    folder: &'a str,
    bytes: i64,
    modified_at: i64,
    found_at: Option<i64>,
}

#[derive(Default)]
struct Scan {
    /// Another scan must follow, because the folders changed.
    again: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanResult {
    finished_at: i64,
    songs: usize,
    added: usize,
    removed: usize,
    unreadable: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Scanning {
    pub found: usize,
}

/// The music folders, how scanning goes, and every song found, in the list's order.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLibrary {
    pub folders: Vec<String>,
    /// None when no scan runs.
    pub scanning: Option<Scanning>,
    pub last_scan: Option<Value>,
    pub tracks: Vec<SavedTrack>,
}

pub struct LocalFiles {
    db: Arc<Db>,
    running: Mutex<Option<Scan>>,
    /// Songs the running scan has found so far.
    found: AtomicUsize,
}

impl LocalFiles {
    pub fn new(db: Arc<Db>) -> Arc<LocalFiles> {
        Arc::new(LocalFiles { db, running: Mutex::default(), found: AtomicUsize::new(0) })
    }

    fn folders(&self) -> Result<Vec<String>> {
        let saved = self.db.read(|c| setting(c, FOLDERS))?;
        Ok(saved.map_or(Ok(Vec::new()), |json| serde_json::from_str(&json))?)
    }

    /// Save the music folders and scan them. Songs from folders no longer listed are dropped.
    pub fn set_folders(self: &Arc<Self>, folders: &[String]) -> Result<()> {
        let json = serde_json::to_string(folders)?;
        self.db.write(|c| put_setting(c, FOLDERS, &json))?;
        self.scan();
        Ok(())
    }

    /// Scan the folders. A scan asked for while one runs follows it, so the last folders win.
    pub fn scan(self: &Arc<Self>) {
        let mut running = lock(&self.running);
        if let Some(scan) = running.as_mut() {
            scan.again = true;
            return;
        }
        *running = Some(Scan::default());
        self.found.store(0, Ordering::Relaxed);
        let me = self.clone();
        tokio::task::spawn_blocking(move || loop {
            if let Err(e) = me.scan_once() {
                eprintln!("music folder scan failed: {}", e.message());
            }
            let mut running = lock(&me.running);
            if !running.take().is_some_and(|scan| scan.again) {
                return;
            }
            *running = Some(Scan::default());
            me.found.store(0, Ordering::Relaxed);
        });
    }

    fn known(&self) -> Result<HashMap<TrackId, Known>> {
        let sql = "SELECT track_id, path, bytes, modified_at, found_at FROM local_files";
        let row = |r: &rusqlite::Row<'_>| {
            let known = Known {
                path: r.get(1)?,
                bytes: r.get(2)?,
                modified_at: r.get(3)?,
                found_at: r.get(4)?,
            };
            Ok((r.get(0)?, known))
        };
        Ok(self.db.read(|c| all(c, sql, [], row))?.into_iter().collect())
    }

    fn scan_once(&self) -> Result<()> {
        let folders = self.folders()?;
        // By id, not by path: Windows gives a file renamed only in letter case a new path, not a new id.
        let known = self.known()?;
        let mut seen = HashSet::new();
        let (mut unread, mut unreadable) = (Vec::new(), Vec::new());
        for folder in &folders {
            let top = Path::new(folder);
            let closed = walk(top, |path, info| {
                let id = local_id(&path);
                let Some(text) = path.to_str() else { return };
                if !seen.insert(id.clone()) {
                    return;
                }
                let since = info.modified().ok().and_then(|at| at.duration_since(UNIX_EPOCH).ok());
                let modified_at =
                    since.map_or(0, |since| ((since.as_nanos() + 500_000) / 1_000_000) as i64);
                let (bytes, old) = (info.len() as i64, known.get(&id));
                if old.is_some_and(|o| {
                    (o.path.as_str(), o.bytes, o.modified_at) == (text, bytes, modified_at)
                }) {
                    self.found.fetch_add(1, Ordering::Relaxed);
                    return;
                }
                unread.push(Unread {
                    id,
                    folder,
                    bytes,
                    modified_at,
                    found_at: old.map(|o| o.found_at),
                    path,
                });
            });
            // A drive that is not plugged in keeps its songs until it can be read again.
            for closed in closed {
                let inside = |known: &Known| {
                    Path::new(&path_key(Path::new(&known.path))).starts_with(path_key(&closed))
                };
                seen.extend(
                    known.iter().filter(|(_, known)| inside(known)).map(|(id, _)| id.clone()),
                );
                if closed == top {
                    unreadable.push(folder.clone());
                }
            }
        }
        self.read_all(&unread)?;
        let gone: Vec<_> = known.keys().filter(|id| !seen.contains(*id)).collect();
        let result = ScanResult {
            finished_at: now_ms(),
            songs: seen.len(),
            added: unread.iter().filter(|file| file.found_at.is_none()).count(),
            removed: gone.len(),
            unreadable,
        };
        let result = serde_json::to_string(&result)?;
        self.db.write(|c| {
            for id in gone {
                c.prepare_cached("DELETE FROM local_files WHERE track_id = ?1")?.execute([id])?;
                song_order::forget(c, SongList::Local, id)?;
            }
            put_setting(c, LAST_SCAN, &result)
        })
    }

    /// Read the tags of these files and store their songs, a few files at once.
    fn read_all(&self, files: &[Unread<'_>]) -> Result<()> {
        let next = AtomicUsize::new(0);
        let read = || {
            while let Some(file) = files.get(next.fetch_add(1, Ordering::Relaxed)) {
                let track = read_song(&file.path, file.id.clone(), file.modified_at);
                self.db.write(|c| {
                    save_track(c, &track)?;
                    c.prepare_cached(
                        "INSERT INTO local_files (track_id, path, folder, bytes, modified_at, found_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                         ON CONFLICT (track_id) DO UPDATE SET
                           path = excluded.path, folder = excluded.folder, bytes = excluded.bytes,
                           modified_at = excluded.modified_at",
                    )?
                    .execute(params![
                        file.id,
                        file.path.to_str(),
                        file.folder,
                        file.bytes,
                        file.modified_at,
                        file.found_at.unwrap_or_else(now_ms),
                    ])?;
                    Ok(())
                })?;
                self.found.fetch_add(1, Ordering::Relaxed);
            }
            Ok(())
        };
        thread::scope(|scope| {
            let readers: Vec<_> =
                (0..READERS.min(files.len())).map(|_| scope.spawn(read)).collect();
            let ended = |reader: thread::ScopedJoinHandle<'_, Result<()>>| {
                reader.join().unwrap_or_else(|_| Err(Error::failed("reading the files stopped")))
            };
            readers.into_iter().try_for_each(ended)
        })
    }

    pub fn state(&self) -> Result<LocalLibrary> {
        let running = lock(&self.running).is_some();
        self.db.read(|c| {
            let last_scan = setting(c, LAST_SCAN)?.map(|json| serde_json::from_str(&json));
            Ok(LocalLibrary {
                folders: setting(c, FOLDERS)?
                    .map_or(Ok(Vec::new()), |json| serde_json::from_str(&json))?,
                scanning: running.then(|| Scanning { found: self.found.load(Ordering::Relaxed) }),
                last_scan: last_scan.transpose()?,
                tracks: list_songs(c, SongList::Local)?,
            })
        })
    }

    /// The file of a local song, or None when no scan found one for this id.
    pub fn file(&self, id: &TrackId) -> Result<Option<PathBuf>> {
        let sql = "SELECT path FROM local_files WHERE track_id = ?1";
        let path: Option<String> = self.db.read(|c| first(c, sql, [id], |r| r.get(0)))?;
        Ok(path.map(PathBuf::from))
    }

    /// The picture in a local song's file, or None when it has none.
    pub async fn cover(&self, id: &TrackId) -> Result<Option<Vec<u8>>> {
        let Some(path) = self.file(id)? else {
            return Ok(None);
        };
        let picture = move || {
            let file = read_tags(&path, false)?;
            let picture = file
                .primary_tag()
                .into_iter()
                .chain(file.tags())
                .find_map(|tag| tag.pictures().first());
            picture.map(|picture| picture.data().to_vec())
        };
        Ok(tokio::task::spawn_blocking(picture).await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{like, likes};
    use crate::testing::{mp3, until, wav, Dice, TempFolder, PNG};
    use serde_json::json;

    /// A music folder with a tagged MP3 and WAV, an untagged WAV, a broken file and some non-audio.
    fn music() -> TempFolder {
        let folder = TempFolder::new();
        folder.write("Mock Album/one.mp3", &mp3("Quiet One", "Mock Artist", "Mock Album", PNG));
        folder.write(
            "Mock Album/two.wav",
            &wav(500, &[("INAM", "Quiet Two"), ("IART", "Mock Artist")]),
        );
        folder.write("loose/untagged.wav", &wav(250, &[]));
        folder.write("loose/broken.flac", b"not audio at all");
        folder.write("notes.txt", b"a text file");
        folder.write("Mock Album/cover.png", PNG);
        folder
    }

    fn files() -> Arc<LocalFiles> {
        LocalFiles::new(Arc::new(Db::in_memory()))
    }

    /// Scan these folders and wait for the end.
    async fn scan(local: &Arc<LocalFiles>, folders: &[&Path]) -> LocalLibrary {
        let folders: Vec<_> = folders.iter().map(|f| f.display().to_string()).collect();
        local.set_folders(&folders).unwrap();
        until(|| lock(&local.running).is_none()).await;
        local.state().unwrap()
    }

    fn titles(state: &LocalLibrary) -> Vec<&str> {
        let mut titles: Vec<_> = state.tracks.iter().map(|t| t.track.title.as_str()).collect();
        titles.sort_unstable();
        titles
    }

    fn by_title<'a>(state: &'a LocalLibrary, title: &str) -> &'a SavedTrack {
        state.tracks.iter().find(|t| t.track.title == title).unwrap()
    }

    /// The last scan's songs, new ones and dropped ones.
    fn counts(state: &LocalLibrary) -> [u64; 3] {
        let scan = state.last_scan.as_ref().unwrap();
        ["songs", "added", "removed"].map(|name| scan[name].as_u64().unwrap())
    }

    #[tokio::test]
    async fn a_scan_reads_tags_and_falls_back_to_the_file_name() {
        let (local, folder) = (files(), music());
        let state = scan(&local, &[&folder.path("")]).await;
        assert_eq!(titles(&state), ["Quiet One", "Quiet Two", "broken", "untagged"]);
        assert_eq!((counts(&state), state.scanning.is_none()), ([4, 4, 0], true));
        let one = &by_title(&state, "Quiet One").track;
        assert_eq!(one.id, local_id(&folder.path("Mock Album/one.mp3")));
        assert!(TrackId::parse(one.id.as_str()).unwrap().is_local());
        assert_eq!(one.artists, [Named { id: String::new(), name: "Mock Artist".into() }]);
        let album = one.album.as_ref().unwrap();
        assert_eq!(album.id, format!("local-album:{}", hash16("Mock Artist\nMock Album")));
        assert!(
            one.artwork_url.starts_with(&format!("/api/local/{}/cover?v=1", one.id)),
            "{}",
            one.artwork_url
        );
        assert!(one.duration_ms > 0);
        let two = &by_title(&state, "Quiet Two").track;
        assert_eq!((two.duration_ms, two.artwork_url.as_str()), (500, ""));
        assert_eq!(by_title(&state, "untagged").track.duration_ms, 250);
        assert_eq!(by_title(&state, "broken").track.artists, []);
        assert_eq!(local.cover(&one.id).await.unwrap().unwrap(), PNG);
        assert_eq!(local.cover(&two.id).await.unwrap(), None);
    }

    /// The TypeScript server gave these ids to the songs that are in the owner's likes and playlists.
    #[test]
    fn ids_are_the_ones_the_library_already_holds() {
        if cfg!(windows) {
            assert_eq!(
                local_id(Path::new("C:\\Mock\\Song É.mp3")).as_str(),
                "local:e14fbab616a99946"
            );
        } else {
            assert_eq!(local_id(Path::new("/mock/Song É.mp3")).as_str(), "local:07a2013141f670be");
        }
    }

    #[tokio::test]
    async fn a_rescan_drops_adds_and_reads_again_only_what_changed() {
        let (local, folder) = (files(), music());
        let before = scan(&local, &[&folder.path("")]).await;
        fs::remove_file(folder.path("Mock Album/two.wav")).unwrap();
        folder.write("new/three.wav", &wav(500, &[("INAM", "Quiet Three")]));
        folder.write("loose/untagged.wav", &wav(300, &[("INAM", "Now Tagged")]));
        let after = scan(&local, &[&folder.path("")]).await;
        assert_eq!(titles(&after), ["Now Tagged", "Quiet One", "Quiet Three", "broken"]);
        assert_eq!(counts(&after), [4, 1, 1]);
        assert_eq!(by_title(&after, "Quiet One"), by_title(&before, "Quiet One"));
        assert_eq!(by_title(&after, "Now Tagged").added_at, by_title(&before, "untagged").added_at);
    }

    #[tokio::test]
    async fn songs_stay_in_the_users_order_and_new_files_go_on_top() {
        let (local, folder) = (files(), TempFolder::new());
        let name = |n: usize| format!("Mock Song {n}.wav");
        let add = |n: usize, ms| drop(folder.write(&name(n), &wav(ms, &[])));
        let order = |state: &LocalLibrary| -> Vec<String> {
            state.tracks.iter().map(|t| t.track.title[10..].to_owned()).collect()
        };
        let put_last = |n: usize| {
            let id = local_id(&folder.path(&name(n)));
            local.db.write(|c| song_order::move_song(c, SongList::Local, &id, None)).unwrap();
        };
        (1..=3).for_each(|n| add(n, 100));
        scan(&local, &[&folder.path("")]).await;
        [3, 2, 1].into_iter().for_each(put_last);
        add(4, 100);
        // A changed file is the same song.
        add(2, 200);
        assert_eq!(order(&scan(&local, &[&folder.path("")]).await), ["4", "3", "2", "1"]);
        // A file that goes away and comes back is a new one.
        fs::remove_file(folder.path(&name(2))).unwrap();
        scan(&local, &[&folder.path("")]).await;
        put_last(4);
        add(2, 100);
        assert_eq!(order(&scan(&local, &[&folder.path("")]).await), ["2", "3", "1", "4"]);
    }

    #[tokio::test]
    async fn an_unplugged_drive_keeps_its_songs_and_a_folder_taken_out_loses_them() {
        let (local, folder) = (files(), TempFolder::new());
        folder.write("first/a.wav", &wav(100, &[("INAM", "From First")]));
        folder.write("second/b.wav", &wav(100, &[("INAM", "From Second")]));
        let (first, second) = (folder.path("first"), folder.path("second"));
        scan(&local, &[&first, &second]).await;
        fs::rename(&first, folder.path("unplugged")).unwrap();
        let state = scan(&local, &[&first, &second]).await;
        assert_eq!(titles(&state), ["From First", "From Second"]);
        assert_eq!(state.last_scan.unwrap()["unreadable"], json!([first]));
        fs::rename(folder.path("unplugged"), &first).unwrap();
        let state = scan(&local, &[&second]).await;
        assert_eq!((titles(&state), counts(&state)), (vec!["From Second"], [1, 0, 1]));
    }

    #[tokio::test]
    async fn a_file_renamed_only_in_letter_case_is_the_same_song_on_windows() {
        let (local, folder) = (files(), TempFolder::new());
        folder.write("mock song.wav", &wav(100, &[]));
        let before = scan(&local, &[&folder.path("")]).await;
        local.db.write(|c| like(c, &before.tracks[0].track, Some(5))).unwrap();
        fs::rename(folder.path("mock song.wav"), folder.path("Mock Song.wav")).unwrap();
        let after = scan(&local, &[&folder.path("")]).await;
        assert_eq!(titles(&after), ["Mock Song"]);
        assert_eq!(local.db.read(likes).unwrap().len(), 1);
        if cfg!(windows) {
            assert_eq!(after.tracks[0].added_at, before.tracks[0].added_at);
            assert_eq!(
                (&after.tracks[0].track.id, counts(&after)),
                (&before.tracks[0].track.id, [1, 0, 0])
            );
        }
    }

    /// Random changes on disk, and random folders to scan: the library holds what is there.
    #[tokio::test]
    async fn after_any_changes_a_scan_leaves_exactly_the_songs_that_are_there() {
        let names = ["a.wav", "A.wav", "b.wav", "sub/c.wav", "sub/C.WAV", "notes.txt"];
        let choices: [&[&str]; 4] = [&[""], &["", "sub"], &["sub", ""], &["sub"]];
        let mut dice = Dice(7);
        for _ in 0..25 {
            let (local, folder) = (files(), TempFolder::new());
            folder.write("sub/other.txt", b"");
            for _ in 0..6 {
                let name = names[dice.roll(names.len())];
                match dice.roll(3) {
                    0 => {
                        folder.write(name, &wav(10, &[]));
                    }
                    1 => {
                        let _ = fs::remove_file(folder.path(name));
                    }
                    _ => {
                        let (parent, file) = name.rsplit_once('/').unwrap_or(("", name));
                        let to = folder.path(parent).join(file.to_uppercase());
                        let _ = fs::rename(folder.path(name), to);
                    }
                }
                let folders: Vec<_> =
                    choices[dice.roll(4)].iter().map(|f| folder.path(f)).collect();
                let state =
                    scan(&local, &folders.iter().map(PathBuf::as_path).collect::<Vec<_>>()).await;
                let found: HashSet<_> = state
                    .tracks
                    .iter()
                    .map(|t| local.file(&t.track.id).unwrap().unwrap())
                    .collect();
                let mut there = HashSet::new();
                for folder in &folders {
                    walk(folder, |path, _| {
                        there.insert(path);
                    });
                }
                assert_eq!(found, there);
                assert_eq!(counts(&state)[0], there.len() as u64);
            }
        }
    }

    #[test]
    fn folders_are_full_paths_that_exist_each_once() {
        let folder = music();
        let path = |name: &str| folder.path(name).display().to_string();
        let twice = json!([path("loose"), format!(" {}/", path("Mock Album/../loose"))]);
        assert_eq!(parse_folders(&twice).unwrap(), [path("loose")]);
        for (bad, why) in [
            (json!(["songs/mine"]), "full path"),
            (json!([7]), "full path"),
            (json!([path("nothing here")]), "There is no folder at"),
            (json!([path("notes.txt")]), "There is no folder at"),
            (json!("x"), "Add up to 20"),
            (json!(vec![path(""); 21]), "Add up to 20"),
        ] {
            assert!(parse_folders(&bad).unwrap_err().message().contains(why), "{bad}");
        }
    }

    #[test]
    fn a_picture_is_what_its_bytes_say() {
        assert_eq!(picture_type(PNG), "image/png");
        assert_eq!(picture_type(b"RIFF1234WEBPVP8 "), "image/webp");
        assert_eq!(picture_type(b"<svg onload=alert(1)>"), "image/jpeg");
    }
}
