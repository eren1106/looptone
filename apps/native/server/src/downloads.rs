//! YouTube songs saved on this computer for offline play, as YouTube serves them: no conversion, so
//! no ffmpeg. Each comes from its direct link (streams.rs), or through yt-dlp when that fails.
//!
//! A row in `downloads` is a song the user asked for. It gets its file name only once the whole file
//! is in the downloads folder, so a half file is never served. The queue lives in the database: after
//! a restart, a song that was queued or half downloaded starts again from the beginning.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::params;
use uuid::Uuid;

use crate::db::{now_ms, Db};
use crate::error::{Error, Result};
use crate::files::extension;
use crate::jobs::{lock, Transfer};
use crate::library::{all, first, save_track, tracks_by_id};
use crate::link::watch_url;
use crate::song_order::{self, SongList};
use crate::streams::Streams;
use crate::types::{is_id_byte, Download, DownloadStatus, Track, TrackId, VideoId};
use crate::ytdlp::YtDlp;

/// Songs saved at once.
const MAX_ACTIVE: usize = 2;
/// Where a song is saved until it is whole. Whatever is in it at the start is from a run that stopped.
const PARTIAL: &str = ".partial";
/// The start of the lines yt-dlp prints for Looptone: bytes so far, all bytes, all bytes as a guess.
const PROGRESS: &str = "looptone-progress";

struct Row {
    id: TrackId,
    requested_at: i64,
    /// The file and when it was saved. None until the whole file is there.
    saved: Option<(String, i64, i64)>,
    failure: Option<String>,
}

pub struct Downloads {
    db: Arc<Db>,
    streams: Arc<Streams>,
    yt_dlp: YtDlp,
    /// Looptone's own: files in it that no row names are removed at the start.
    folder: PathBuf,
    active: Mutex<HashMap<TrackId, Arc<Transfer>>>,
    /// Hears of each song whose file is in place, to fetch what else it needs offline.
    on_saved: Box<dyn Fn(TrackId) + Send + Sync>,
}

fn rows(db: &Db) -> Result<Vec<Row>> {
    let sql = "SELECT track_id, requested_at, path, bytes, saved_at, failure FROM downloads
               ORDER BY requested_at DESC, track_id";
    let row = |r: &rusqlite::Row<'_>| {
        let path: Option<String> = r.get(2)?;
        let saved = match path {
            Some(path) => Some((path, r.get(3)?, r.get(4)?)),
            None => None,
        };
        Ok(Row { id: r.get(0)?, requested_at: r.get(1)?, saved, failure: r.get(5)? })
    };
    db.read(|c| all(c, sql, [], row))
}

/// Make the folder match the library: no half files, no rows without their file, no strays.
fn tidy(db: &Db, folder: &Path) -> Result<()> {
    fs::create_dir_all(folder)?;
    let _ = fs::remove_dir_all(folder.join(PARTIAL));
    let mut named = HashSet::new();
    for row in rows(db)? {
        let Some((path, ..)) = row.saved else {
            continue;
        };
        if folder.join(&path).exists() {
            named.insert(path);
        } else {
            forget(db, &row.id)?;
        }
    }
    for entry in fs::read_dir(folder)?.flatten() {
        let stray = !entry.file_name().to_str().is_some_and(|name| named.contains(name));
        if stray && entry.file_type().is_ok_and(|t| t.is_file()) {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(())
}

/// Take a song off the list. Answers with the name of its file, if it had one.
fn forget(db: &Db, id: &TrackId) -> Result<Option<String>> {
    let sql = "DELETE FROM downloads WHERE track_id = ?1 RETURNING path";
    Ok(db.write(|c| first(c, sql, [id], |r| r.get(0)))?.flatten())
}

/// The percent in one of yt-dlp's progress lines. None for any other line.
fn percent_in(line: &str) -> Option<u8> {
    let mut numbers =
        line.split_once(PROGRESS)?.1.split_whitespace().map(|n| n.parse::<f64>().ok());
    let (done, all, guess) = (numbers.next()??, numbers.next()?, numbers.next()?);
    let all = all.or(guess).filter(|all| *all > 0.0)?;
    Some((done / all * 100.0).clamp(0.0, 100.0) as u8)
}

/// Why yt-dlp failed, in words the user can act on.
fn failure_in(said: &str) -> String {
    let mut lines = said.trim().lines();
    let line = lines.clone().rfind(|l| l.starts_with("ERROR:")).or_else(|| lines.next_back());
    let line = line.unwrap_or_default();
    let lower = line.to_lowercase();
    let says = |any: &[&str]| any.iter().any(|words| lower.contains(words));
    let offline = ["getaddrinfo", "resolve", "unreachable", "timed out", "urlopen error"];
    if says(&offline) || says(&["connection refused", "connection reset"]) {
        return "No internet connection. Try again once you are online.".into();
    }
    if says(&["video unavailable", "private video", "not available", "been removed"]) {
        return "This song isn't available on YouTube any more.".into();
    }
    let message = line.strip_prefix("ERROR:").unwrap_or(line).trim();
    // Without the "[youtube] jNQXAC9IVRw:" in front.
    let after_id = message.strip_prefix('[').and_then(|m| m.split_once(']')?.1.split_once(':'));
    let after_id = after_id.filter(|(id, _)| id.trim().bytes().all(is_id_byte));
    let message: String = after_id.map_or(message, |(_, m)| m.trim()).chars().take(200).collect();
    if message.is_empty() {
        "yt-dlp stopped without saying why.".into()
    } else {
        format!("yt-dlp: {message}")
    }
}

/// Remove a work folder. yt-dlp can hold its file open for a moment after it is stopped.
async fn remove_folder(path: &Path) {
    for _ in 0..20 {
        match fs::remove_dir_all(path) {
            Err(e) if e.kind() != ErrorKind::NotFound => {
                tokio::time::sleep(Duration::from_millis(100)).await
            }
            _ => return,
        }
    }
}

impl Downloads {
    /// Go on with the songs that were waiting when Looptone last stopped.
    pub fn new(
        db: Arc<Db>,
        streams: Arc<Streams>,
        yt_dlp: YtDlp,
        folder: PathBuf,
        on_saved: impl Fn(TrackId) + Send + Sync + 'static,
    ) -> Result<Arc<Downloads>> {
        tidy(&db, &folder)?;
        let on_saved = Box::new(on_saved);
        let me =
            Arc::new(Downloads { db, streams, yt_dlp, folder, active: Mutex::default(), on_saved });
        me.start_waiting()?;
        Ok(me)
    }

    /// The songs not saved yet, the latest request on top, then the saved ones in their order.
    pub fn list(&self) -> Result<Vec<Download>> {
        let (saved, mut rows): (Vec<_>, Vec<_>) =
            rows(&self.db)?.into_iter().partition(|row| row.saved.is_some());
        let mut saved: HashMap<_, _> = saved.into_iter().map(|row| (row.id.clone(), row)).collect();
        let order = self.db.read(|c| song_order::songs(c, SongList::Downloaded))?;
        rows.extend(order.iter().filter_map(|(id, _)| saved.remove(id)));
        let mut tracks = self.db.read(|c| tracks_by_id(c, rows.iter().map(|row| &row.id)))?;
        let active = lock(&self.active);
        let download = |row: Row| {
            let status = match (row.saved, row.failure, active.get(&row.id)) {
                (Some((_, bytes, saved_at)), ..) => DownloadStatus::Done { bytes, saved_at },
                (_, Some(reason), _) => DownloadStatus::Failed { reason },
                (_, _, Some(job)) => DownloadStatus::Downloading { percent: job.percent() },
                _ => DownloadStatus::Queued,
            };
            Some(Download {
                track: tracks.remove(&row.id)?,
                requested_at: row.requested_at,
                status,
            })
        };
        Ok(rows.into_iter().filter_map(download).collect())
    }

    /// Queue YouTube songs, in the order given. Local files are left out: they are here already.
    /// Asking again leaves a song that is saved or on its way alone, and tries a failed one again.
    /// `undo` brings back removed songs, to the place they had in the list.
    pub fn request(self: &Arc<Self>, tracks: &[Track], undo: bool) -> Result<()> {
        let mut at = now_ms();
        self.db.write(|c| {
            for track in tracks.iter().filter(|t| !t.id.is_local()) {
                save_track(c, track)?;
                let sql = "SELECT 1 FROM downloads WHERE track_id = ?1";
                if !undo && first(c, sql, [&track.id], |_| Ok(()))?.is_none() {
                    song_order::forget(c, SongList::Downloaded, &track.id)?;
                }
                c.prepare_cached(
                    "INSERT INTO downloads (track_id, requested_at) VALUES (?1, ?2)
                     ON CONFLICT (track_id) DO UPDATE SET requested_at = excluded.requested_at, failure = NULL
                     WHERE failure IS NOT NULL",
                )?
                .execute(params![track.id, at])?;
                // A millisecond apart, so that a playlist downloads in its own order.
                at += 1;
            }
            Ok(())
        })?;
        self.start_waiting()
    }

    /// Stop a download, or delete a downloaded file.
    pub fn remove(&self, id: &TrackId) -> Result<()> {
        let path = forget(&self.db, id)?;
        if let Some(job) = lock(&self.active).get(id) {
            job.stop();
        }
        if let Some(path) = path {
            let _ = fs::remove_file(self.folder.join(path));
        }
        Ok(())
    }

    /// The whole downloaded file of a song, or None when it is not downloaded.
    pub fn file(&self, id: &TrackId) -> Result<Option<PathBuf>> {
        let sql = "SELECT path FROM downloads WHERE track_id = ?1";
        let path = self.db.read(|c| first(c, sql, [id], |r| r.get::<_, Option<String>>(0)))?;
        Ok(path.flatten().map(|name| self.folder.join(name)))
    }

    /// Start waiting songs, the oldest request first, until MAX_ACTIVE run.
    fn start_waiting(self: &Arc<Self>) -> Result<()> {
        let sql = "SELECT track_id FROM downloads WHERE path IS NULL AND failure IS NULL
                   ORDER BY requested_at, track_id";
        let mut active = lock(&self.active);
        let waiting: Vec<TrackId> = self.db.read(|c| all(c, sql, [], |r| r.get(0)))?;
        for id in waiting {
            if active.len() >= MAX_ACTIVE {
                break;
            }
            let (false, Some(video)) = (active.contains_key(&id), id.video()) else {
                continue;
            };
            let job = Arc::new(Transfer::default());
            active.insert(id.clone(), job.clone());
            tokio::spawn(self.clone().run(id, video, job));
        }
        Ok(())
    }

    /// One song, from the queue to the downloads folder.
    async fn run(self: Arc<Self>, id: TrackId, video: VideoId, job: Arc<Transfer>) {
        // A folder of its own, so that nothing left by an earlier try gets in the way.
        let work = self.folder.join(PARTIAL).join(Uuid::new_v4().to_string());
        let saved = tokio::select! {
            saved = self.save(&video, &work, &job) => saved.and_then(|name| self.keep(&id, &work.join(name), &job)),
            () = job.stopped() => Ok(false),
        };
        match saved {
            Ok(true) => (self.on_saved)(id.clone()),
            Ok(false) => {}
            Err(e) => {
                let failed =
                    "UPDATE downloads SET failure = ?2 WHERE track_id = ?1 AND path IS NULL";
                let noted = self
                    .db
                    .write(|c| Ok(c.prepare_cached(failed)?.execute(params![id, e.message()])?));
                if let Err(e) = noted {
                    eprintln!("download {id}: {}", e.message());
                }
            }
        }
        remove_folder(&work).await;
        lock(&self.active).remove(&id);
        if let Err(e) = self.start_waiting() {
            eprintln!("downloads: {}", e.message());
        }
    }

    /// Save a song in `work`, and answer with the file's name there.
    async fn save(&self, id: &VideoId, work: &Path, job: &Arc<Transfer>) -> Result<String> {
        fs::create_dir_all(work)?;
        let direct = self.streams.save(id, work, |percent| job.set_percent(percent)).await;
        if let Err(e) = &direct {
            eprintln!("download {id}, trying yt-dlp: {}", e.message());
            job.set_percent(0);
            return self.save_through_yt_dlp(id, work, job.clone()).await;
        }
        direct
    }

    async fn save_through_yt_dlp(
        &self,
        id: &VideoId,
        work: &Path,
        job: Arc<Transfer>,
    ) -> Result<String> {
        let progress = format!(
            "download:{PROGRESS} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s"
        );
        let into = work.join(format!("{id}.%(ext)s")).display().to_string();
        let mut args = vec!["--no-playlist", "-f", "bestaudio", "--newline", "--no-mtime"];
        let url = watch_url(id);
        args.extend(["--progress-template", &progress, "-o", &into, &url]);
        let on_line = move |line: &str| {
            if let Some(percent) = percent_in(line) {
                job.set_percent(percent);
            }
        };
        let output = self.yt_dlp.run_and_hear(&args, Box::new(on_line)).await?;
        if !output.ok {
            return Err(Error::Failed(failure_in(&output.err)));
        }
        let names =
            fs::read_dir(work)?.flatten().filter_map(|entry| entry.file_name().into_string().ok());
        let whole = |name: &String| !name.ends_with(".part") && !name.ends_with(".ytdl");
        names
            .into_iter()
            .find(whole)
            .ok_or_else(|| Error::failed("yt-dlp finished without saving the song."))
    }

    /// Move a whole file into the downloads folder and write it down. False when the song was removed
    /// while it finished: then the file goes too.
    fn keep(&self, id: &TrackId, saved: &Path, job: &Transfer) -> Result<bool> {
        let name = format!("{id}.{}", extension(saved));
        let file = self.folder.join(&name);
        fs::rename(saved, &file)?;
        let bytes = fs::metadata(&file)?.len() as i64;
        let sql = "UPDATE downloads SET path = ?2, bytes = ?3, saved_at = ?4, failure = NULL WHERE track_id = ?1";
        let row = params![id, name, bytes, now_ms()];
        let kept =
            !job.is_stopped() && self.db.write(|c| Ok(c.prepare_cached(sql)?.execute(row)? > 0))?;
        if !kept {
            let _ = fs::remove_file(&file);
        }
        Ok(kept)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{
        fake_youtube, fake_yt_dlp, id, song, until, FakeYoutube, Runs, TempFolder,
    };

    struct Setup {
        db: Arc<Db>,
        folder: TempFolder,
        youtube: FakeYoutube,
        yt_dlp: YtDlp,
        runs: Runs,
    }

    /// A library in memory, a YouTube that gives no songs until told to, and a yt-dlp that waits.
    async fn setup() -> Setup {
        let (yt_dlp, runs) = fake_yt_dlp();
        let db = Arc::new(Db::in_memory());
        Setup { db, folder: TempFolder::new(), youtube: fake_youtube().await, yt_dlp, runs }
    }

    impl Setup {
        fn start(&self) -> Arc<Downloads> {
            let streams = Streams::new(self.youtube.client(), self.yt_dlp.clone());
            Downloads::new(
                self.db.clone(),
                streams,
                self.yt_dlp.clone(),
                self.folder.path("songs"),
                |_| {},
            )
            .unwrap()
        }

        fn files(&self) -> Vec<String> {
            let entries = fs::read_dir(self.folder.path("songs")).unwrap().flatten();
            let names = entries.map(|e| e.file_name().into_string().unwrap());
            let mut names: Vec<_> = names.filter(|name| name != PARTIAL).collect();
            names.sort();
            names
        }
    }

    fn status(downloads: &Downloads, n: usize) -> Option<DownloadStatus> {
        downloads.list().unwrap().into_iter().find(|d| d.track.id == id(n)).map(|d| d.status)
    }

    fn done(downloads: &Downloads, n: usize) -> bool {
        matches!(status(downloads, n), Some(DownloadStatus::Done { .. }))
    }

    #[tokio::test]
    async fn a_song_goes_from_queued_to_a_percent_to_done() {
        let mut s = setup().await;
        let downloads = s.start();
        downloads.request(&[song(1, "A")], false).unwrap();
        let mut run = s.runs.recv().await.unwrap();
        assert!(run.args.contains(&"bestaudio".into()), "{:?}", run.args);
        assert!(run.args.contains(&"https://www.youtube.com/watch?v=video_00001".into()));
        assert_eq!(status(&downloads, 1), Some(DownloadStatus::Downloading { percent: 0 }));
        run.say("[download] looptone-progress 256 1024 NA");
        assert_eq!(status(&downloads, 1), Some(DownloadStatus::Downloading { percent: 25 }));
        run.say("looptone-progress 512 NA 1024.0");
        assert_eq!(status(&downloads, 1), Some(DownloadStatus::Downloading { percent: 50 }));
        assert_eq!(downloads.file(&id(1)).unwrap(), None);
        run.save(b"0123456789", "m4a");
        until(|| done(&downloads, 1)).await;
        assert_eq!(s.files(), ["video_00001.m4a"]);
        assert_eq!(downloads.file(&id(1)).unwrap(), Some(s.folder.path("songs/video_00001.m4a")));
        // Still there after a restart, and nothing is fetched again.
        let again = s.start();
        assert_eq!(again.list().unwrap(), downloads.list().unwrap());
        assert!(s.runs.try_recv().is_err());
    }

    #[tokio::test]
    async fn two_download_at_once_in_the_order_they_were_asked_for() {
        let mut s = setup().await;
        let downloads = s.start();
        downloads.request(&[song(1, "A"), song(2, "A"), song(3, "A")], false).unwrap();
        let mut runs = [s.runs.recv().await.unwrap(), s.runs.recv().await.unwrap()];
        runs.sort_by(|a, b| a.args.last().cmp(&b.args.last()));
        assert_eq!(status(&downloads, 3), Some(DownloadStatus::Queued));
        assert!(s.runs.try_recv().is_err());
        let [_one, two] = runs;
        two.save(b"two", "webm");
        let third = s.runs.recv().await.unwrap();
        assert!(third.args.last().unwrap().ends_with("video_00003"));
        assert!(done(&downloads, 2) && !done(&downloads, 1));
    }

    #[tokio::test]
    async fn a_failed_download_says_why_and_can_be_tried_again() {
        let mut s = setup().await;
        let downloads = s.start();
        downloads.request(&[song(1, "A")], false).unwrap();
        s.runs
            .recv()
            .await
            .unwrap()
            .fail("ERROR: [youtube] video_00001: Sign in to confirm your age");
        let reason = "yt-dlp: Sign in to confirm your age".to_owned();
        until(|| status(&downloads, 1) == Some(DownloadStatus::Failed { reason: reason.clone() }))
            .await;
        downloads.request(&[song(1, "A")], false).unwrap();
        s.runs.recv().await.unwrap().save(b"song", "webm");
        until(|| done(&downloads, 1)).await;
        // Asking for a song that is here changes nothing.
        let before = downloads.list().unwrap();
        downloads.request(&[song(1, "A")], false).unwrap();
        assert_eq!(downloads.list().unwrap(), before);
    }

    #[test]
    fn failures_are_told_in_words_the_user_can_act_on() {
        let offline = "No internet connection. Try again once you are online.";
        let gone = "This song isn't available on YouTube any more.";
        for (said, want) in [
            ("WARNING: x\nERROR: [youtube] a: Unable to download: <urlopen error [Errno 11001] getaddrinfo failed>", offline),
            ("ERROR: [youtube] a-_1: Video unavailable. It is private\nmore", gone),
            ("ERROR: [youtube] a-_1: Mock reason: with a colon", "yt-dlp: Mock reason: with a colon"),
            ("ERROR: [generic] Mock words here: more", "yt-dlp: [generic] Mock words here: more"),
            ("first\nlast line", "yt-dlp: last line"),
            ("  ", "yt-dlp stopped without saying why."),
        ] {
            assert_eq!(failure_in(said), want);
        }
        assert_eq!(failure_in(&"é".repeat(300)).chars().count(), 208);
    }

    #[tokio::test]
    async fn a_start_cleans_up_and_goes_on_with_the_queue() {
        let mut s = setup().await;
        s.folder.write("songs/.partial/cut/video_00001.webm.part", b"half");
        s.folder.write("songs/video_00009.webm", b"stray");
        s.folder.write("songs/video_00003.webm", b"here");
        let add = |n: usize, path: Option<&str>| {
            let saved = path.map(|_| 4);
            s.db.write(|c| {
                save_track(c, &song(n, "A"))?;
                let sql = "INSERT INTO downloads (track_id, requested_at, path, bytes, saved_at) VALUES (?1, ?2, ?3, ?4, ?4)";
                Ok(c.execute(sql, params![id(n), n as i64, path, saved])?)
            })
        };
        add(1, None).unwrap();
        add(2, Some("video_00002.webm")).unwrap();
        add(3, Some("video_00003.webm")).unwrap();
        let downloads = s.start();
        assert!(!s.folder.path("songs/.partial/cut").exists());
        assert_eq!(s.files(), ["video_00003.webm"]);
        assert_eq!((status(&downloads, 2), done(&downloads, 3)), (None, true));
        s.runs.recv().await.unwrap().save(b"whole", "webm");
        until(|| done(&downloads, 1)).await;
        assert_eq!(fs::read(s.folder.path("songs/video_00001.webm")).unwrap(), b"whole");
    }

    #[tokio::test]
    async fn a_song_comes_straight_from_youtube_and_from_yt_dlp_when_that_breaks_off() {
        let mut s = setup().await;
        s.youtube.put(1, &[7; 3000]);
        let downloads = s.start();
        downloads.request(&[song(1, "A")], false).unwrap();
        until(|| done(&downloads, 1)).await;
        assert_eq!(fs::read(s.folder.path("songs/video_00001.webm")).unwrap(), [7; 3000]);
        assert!(s.runs.try_recv().is_err());
        // A link that gives nothing after the first part.
        s.youtube.put(2, &[8; 3000]);
        s.youtube.cut_at(1000);
        downloads.request(&[song(2, "A")], false).unwrap();
        s.runs.recv().await.unwrap().save(b"whole", "webm");
        until(|| done(&downloads, 2)).await;
        assert_eq!(fs::read(s.folder.path("songs/video_00002.webm")).unwrap(), b"whole");
        until(|| fs::read_dir(s.folder.path("songs/.partial")).unwrap().count() == 0).await;
    }

    #[tokio::test]
    async fn saved_songs_keep_the_order_the_user_gave_them() {
        let mut s = setup().await;
        let downloads = s.start();
        let order = || -> Vec<TrackId> {
            downloads.list().unwrap().into_iter().map(|d| d.track.id).collect()
        };
        let put_last = |n| {
            downloads.db.write(|c| song_order::move_song(c, SongList::Downloaded, &id(n), None))
        };
        for n in 1..=3 {
            downloads.request(&[song(n, "A")], false).unwrap();
            s.runs.recv().await.unwrap().save(b"song", "webm");
            until(|| done(&downloads, n)).await;
            // The next song is saved in a later millisecond.
            tokio::time::sleep(Duration::from_millis(3)).await;
        }
        assert_eq!(order(), [id(3), id(2), id(1)]);
        put_last(3).unwrap();
        assert_eq!(order(), [id(2), id(1), id(3)]);
        // A song on its way is above the saved ones, and can't be moved yet.
        downloads.request(&[song(4, "A")], false).unwrap();
        let run = s.runs.recv().await.unwrap();
        assert_eq!(order(), [id(4), id(2), id(1), id(3)]);
        assert!(put_last(4).is_err());
        run.save(b"song", "webm");
        until(|| done(&downloads, 4)).await;
        assert_eq!(order(), [id(4), id(2), id(1), id(3)]);
        // An undo brings a removed song back to its place. Asked for again, it is a new song.
        for (undo, wanted) in [(true, [4, 2, 1, 3]), (false, [1, 4, 2, 3])] {
            downloads.remove(&id(1)).unwrap();
            downloads.request(&[song(1, "A")], undo).unwrap();
            s.runs.recv().await.unwrap().save(b"song", "webm");
            until(|| done(&downloads, 1)).await;
            assert_eq!(order(), wanted.map(id));
        }
    }

    #[tokio::test]
    async fn removing_stops_a_download_or_deletes_its_file() {
        let mut s = setup().await;
        let downloads = s.start();
        downloads.request(&[song(1, "A"), song(2, "A")], false).unwrap();
        let mut runs = [s.runs.recv().await.unwrap(), s.runs.recv().await.unwrap()];
        runs.sort_by(|a, b| a.args.last().cmp(&b.args.last()));
        let [one, two] = runs;
        one.save(b"one", "webm");
        until(|| done(&downloads, 1)).await;
        downloads.remove(&id(1)).unwrap();
        assert_eq!(s.files(), [""; 0]);
        downloads.remove(&id(2)).unwrap();
        until(|| two.stopped()).await;
        assert_eq!(downloads.list().unwrap(), []);
        // Asked for again while it stops: it starts anew.
        downloads.request(&[song(2, "A")], false).unwrap();
        s.runs.recv().await.unwrap().save(b"two", "webm");
        until(|| done(&downloads, 2)).await;
    }
}
