//! Karaoke: songs played without the singer. The page removes the vocals itself, on the computer's
//! graphics card; the server keeps what that needs: the model, downloaded only when the owner asks,
//! and the instrumentals the page sends back once made.
//!
//! The folder: `models` holds the model, `songs` the finished instrumentals, and `.work` whatever
//! is still arriving, so that a half file is never served or mistaken for a whole one.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use axum::body::Body;
use axum::http::StatusCode;
use futures_util::StreamExt;
use reqwest::Client;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::error::{Error, Result};
use crate::jobs::{lock, Transfer};
use crate::types::{parse_track, Track, TrackId};

/// The model that removes the vocals, the address Ultimate Vocal Remover publishes it at, and the
/// fingerprint of the file Looptone was built on. The page's half is packages/core/src/karaoke.ts.
const MODEL: &str = "UVR-MDX-NET-Inst_HQ_4.onnx";
pub const MODEL_URL: &str =
    "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_4.onnx";
pub const MODEL_SHA256: &str = "3c4b5b9b05090fdf238f38ba5046813982d50e2a652e9cb3324ea79720c3c9c8";

/// An instrumental bigger than this is no song: an hour of Opus at 160 kbps is about 72 MB.
const MAX_SONG_BYTES: usize = 100 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum ModelState {
    Missing,
    Downloading { percent: u8 },
    Ready,
    Failed { reason: String },
}

/// The model, and the instrumentals made so far with the space they take.
#[derive(Debug, PartialEq, Serialize)]
pub struct Setup {
    pub model: ModelState,
    pub songs: usize,
    pub bytes: u64,
}

/// An instrumental, and the song it was made from. None for one made before names were kept.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Made {
    pub id: TrackId,
    pub track: Option<Track>,
    pub bytes: u64,
    pub made_at: i64,
}

#[derive(Default)]
struct Download {
    running: Option<Arc<Transfer>>,
    failure: Option<String>,
}

pub struct Karaoke {
    models: PathBuf,
    songs: PathBuf,
    work: PathBuf,
    http: Client,
    model_url: String,
    model_sha256: String,
    download: Mutex<Download>,
}

/// A song's file name: a local id's ":" is not allowed in Windows file names.
fn name_of(id: &TrackId) -> String {
    id.as_str().replace(':', "-")
}

/// The id back from a file name, for a song made before its id was kept beside it.
fn id_of(name: &str) -> Option<TrackId> {
    TrackId::parse(
        &name.strip_prefix("local-").map_or(name.to_owned(), |hash| format!("local:{hash}")),
    )
}

fn refuse(why: &str) -> Error {
    Error::Refused(StatusCode::BAD_REQUEST, why.into())
}

/// A file that goes when this does, unless it was moved away by then.
struct WorkFile(PathBuf);

impl Drop for WorkFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

impl Karaoke {
    /// `folder` is Looptone's own.
    pub fn new(
        folder: &Path,
        http: Client,
        model_url: &str,
        model_sha256: &str,
    ) -> Result<Arc<Karaoke>> {
        let [models, songs, work] = ["models", "songs", ".work"].map(|name| folder.join(name));
        let _ = fs::remove_dir_all(&work);
        fs::create_dir_all(&songs)?;
        fs::create_dir_all(&work)?;
        Ok(Arc::new(Karaoke {
            models,
            songs,
            work,
            http,
            model_url: model_url.into(),
            model_sha256: model_sha256.into(),
            download: Mutex::default(),
        }))
    }

    fn work_file(&self) -> WorkFile {
        WorkFile(self.work.join(Uuid::new_v4().to_string()))
    }

    /// Beside each song sits a note: its id and the song it was made from, for the list in Settings.
    fn note(&self, id: &TrackId) -> PathBuf {
        self.songs.join(format!("{}.json", name_of(id)))
    }

    fn song(&self, id: &TrackId) -> PathBuf {
        self.songs.join(format!("{}.ogg", name_of(id)))
    }

    fn model(&self) -> ModelState {
        let download = lock(&self.download);
        if let Some(running) = &download.running {
            return ModelState::Downloading { percent: running.percent() };
        }
        if self.model_file().is_some() {
            return ModelState::Ready;
        }
        download.failure.clone().map_or(ModelState::Missing, |reason| ModelState::Failed { reason })
    }

    /// Every instrumental made: its name, size and time.
    fn files(&self) -> Result<Vec<(String, u64, i64)>> {
        let mut files = Vec::new();
        for entry in fs::read_dir(&self.songs)?.flatten() {
            let name = entry.file_name().into_string().unwrap_or_default();
            let (Some(name), Ok(info)) = (name.strip_suffix(".ogg"), entry.metadata()) else {
                continue;
            };
            let at = info
                .modified()
                .ok()
                .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
                .unwrap_or_default();
            files.push((name.to_owned(), info.len(), at.as_millis() as i64));
        }
        Ok(files)
    }

    pub fn setup(&self) -> Result<Setup> {
        let files = self.files()?;
        Ok(Setup {
            model: self.model(),
            songs: files.len(),
            bytes: files.iter().map(|f| f.1).sum(),
        })
    }

    /// The model, for the page to run. None until it is downloaded.
    pub fn model_file(&self) -> Option<PathBuf> {
        Some(self.models.join(MODEL)).filter(|path| path.exists())
    }

    /// Start downloading the model. Asking while it downloads, or once it is here, does nothing.
    pub fn download_model(self: &Arc<Self>) {
        let mut download = lock(&self.download);
        if download.running.is_some() || self.model_file().is_some() {
            return;
        }
        let transfer = Arc::new(Transfer::default());
        *download = Download { running: Some(transfer.clone()), failure: None };
        let me = self.clone();
        tokio::spawn(async move {
            let ended = tokio::select! {
                ended = me.fetch_model(&transfer) => ended,
                () = transfer.stopped() => return,
            };
            let mut download = lock(&me.download);
            // Unless it was stopped, and maybe started again, just now.
            if download.running.as_ref().is_some_and(|running| Arc::ptr_eq(running, &transfer)) {
                *download = Download {
                    running: None,
                    failure: ended.err().map(|e| e.message().to_owned()),
                };
            }
        });
    }

    /// Download the model into `.work`, check its fingerprint, and only then move it into place.
    async fn fetch_model(&self, transfer: &Transfer) -> Result<()> {
        let unreachable = |_| Error::failed("Couldn't reach GitHub to download the model.");
        let answer = self.http.get(&self.model_url).send().await.map_err(unreachable)?;
        if !answer.status().is_success() {
            let status = answer.status().as_u16();
            return Err(Error::failed(format!(
                "The download failed: the server answered {status}."
            )));
        }
        let into = self.work_file();
        let mut file = tokio::fs::File::create(&into.0).await?;
        let (size, mut got, mut hash) = (answer.content_length(), 0, Sha256::new());
        let mut chunks = answer.bytes_stream();
        while let Some(chunk) = chunks.next().await {
            let chunk = chunk.map_err(unreachable)?;
            hash.update(&chunk);
            file.write_all(&chunk).await?;
            got += chunk.len() as u64;
            if let Some(size) = size.filter(|size| *size > 0) {
                transfer.set_percent((got * 100 / size).min(99) as u8);
            }
        }
        file.flush().await?;
        drop(file);
        if format!("{:x}", hash.finalize()) != self.model_sha256 {
            let wrong = "The downloaded model isn't the expected file, so it was thrown away.";
            return Err(Error::failed(wrong));
        }
        fs::create_dir_all(&self.models)?;
        Ok(fs::rename(&into.0, self.models.join(MODEL))?)
    }

    /// Stop the download, and delete the model and every instrumental.
    pub fn remove_all(&self) -> Result<()> {
        let download = std::mem::take(&mut *lock(&self.download));
        if let Some(running) = download.running {
            running.stop();
        }
        let _ = fs::remove_dir_all(&self.models);
        self.clear_songs()
    }

    /// Delete every instrumental. The model stays.
    pub fn clear_songs(&self) -> Result<()> {
        for entry in fs::read_dir(&self.songs)?.flatten() {
            let _ = fs::remove_file(entry.path());
        }
        Ok(())
    }

    pub fn clear_song(&self, id: &TrackId) {
        let _ = fs::remove_file(self.song(id));
        let _ = fs::remove_file(self.note(id));
    }

    /// Every instrumental made, the newest first.
    pub fn made(&self) -> Result<Vec<Made>> {
        let made = |(name, bytes, made_at): (String, u64, i64)| {
            // One made before names were kept, or whose note is damaged, is still listed.
            let note = fs::read(self.songs.join(format!("{name}.json"))).unwrap_or_default();
            let note: Value = serde_json::from_slice(&note).unwrap_or_default();
            let id = note["id"].as_str().and_then(TrackId::parse).or_else(|| id_of(&name))?;
            Some(Made { id, track: parse_track(&note["track"]), bytes, made_at })
        };
        let mut list: Vec<_> = self.files()?.into_iter().filter_map(made).collect();
        list.sort_by_key(|made| std::cmp::Reverse(made.made_at));
        Ok(list)
    }

    /// Which of these songs have an instrumental. The others are left out.
    pub fn ready(&self, ids: &[TrackId]) -> BTreeMap<TrackId, Value> {
        let ready = ids.iter().filter(|id| self.file(id).is_some());
        ready.map(|id| (id.clone(), json!({ "state": "ready" }))).collect()
    }

    /// Keep an instrumental the page made, of `track`.
    pub async fn save(&self, id: &TrackId, body: Body, track: Option<Track>) -> Result<()> {
        let into = self.work_file();
        let mut file = tokio::fs::File::create(&into.0).await?;
        let (mut size, mut start) = (0, Vec::new());
        let mut chunks = body.into_data_stream();
        while let Some(chunk) = chunks.next().await {
            let chunk = chunk?;
            size += chunk.len();
            if size > MAX_SONG_BYTES {
                return Err(refuse("This file is too big for a song."));
            }
            if start.len() < 4 {
                start.extend(chunk.iter().take(4));
            }
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        drop(file);
        if !start.starts_with(b"OggS") {
            return Err(refuse("This isn't an Ogg file."));
        }
        fs::rename(&into.0, self.song(id))?;
        Ok(fs::write(self.note(id), json!({ "id": id, "track": track }).to_string())?)
    }

    /// A song's instrumental. None until it is made.
    pub fn file(&self, id: &TrackId) -> Option<PathBuf> {
        Some(self.song(id)).filter(|path| path.exists())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{id, serve, song, until, TempFolder};
    use crate::youtube::http_client;
    use axum::routing::get;
    use axum::Router;
    use tokio::sync::Notify;

    const MODEL_BYTES: &[u8] = b"mock model bytes";
    const OGG: &[u8] = b"OggS mock instrumental";

    struct Github {
        half: Notify,
        rest: Notify,
        found: Mutex<bool>,
    }

    /// A stand-in for GitHub that lets the model through in two parts.
    async fn setup(expected: &[u8]) -> (Arc<Karaoke>, Arc<Github>, TempFolder) {
        let github =
            Arc::new(Github { half: Notify::new(), rest: Notify::new(), found: Mutex::new(true) });
        let gate = github.clone();
        let model = move || async move {
            if !*lock(&gate.found) {
                return Err(StatusCode::NOT_FOUND);
            }
            let part = |n: usize, gate: Arc<Github>| async move {
                if n == 0 {
                    gate.half.notified().await
                } else {
                    gate.rest.notified().await
                }
                Ok::<_, std::io::Error>(MODEL_BYTES.chunks(8).nth(n).unwrap())
            };
            let parts = futures_util::stream::iter(0..2).then(move |n| part(n, gate.clone()));
            Ok(([("content-length", "16")], Body::from_stream(parts)))
        };
        let url = format!("{}/model", serve(Router::new().route("/model", get(model))).await);
        let folder = TempFolder::new();
        let sha256 = format!("{:x}", Sha256::digest(expected));
        let karaoke =
            Karaoke::new(&folder.path("karaoke"), http_client().unwrap(), &url, &sha256).unwrap();
        (karaoke, github, folder)
    }

    async fn download(karaoke: &Arc<Karaoke>, github: &Github) {
        karaoke.download_model();
        github.half.notify_one();
        github.rest.notify_one();
        until(|| !matches!(karaoke.model(), ModelState::Downloading { .. })).await;
    }

    #[tokio::test]
    async fn the_model_downloads_when_asked_with_its_progress() {
        let (karaoke, github, _folder) = setup(MODEL_BYTES).await;
        assert_eq!(
            karaoke.setup().unwrap(),
            Setup { model: ModelState::Missing, songs: 0, bytes: 0 }
        );
        karaoke.download_model();
        assert_eq!(karaoke.model(), ModelState::Downloading { percent: 0 });
        github.half.notify_one();
        until(|| karaoke.model() == ModelState::Downloading { percent: 50 }).await;
        assert!(karaoke.model_file().is_none());
        github.rest.notify_one();
        until(|| karaoke.model() == ModelState::Ready).await;
        assert_eq!(fs::read(karaoke.model_file().unwrap()).unwrap(), MODEL_BYTES);
    }

    #[tokio::test]
    async fn a_wrong_or_missing_model_says_so_and_can_be_tried_again() {
        let (karaoke, github, folder) = setup(b"another file").await;
        download(&karaoke, &github).await;
        let reason =
            "The downloaded model isn't the expected file, so it was thrown away.".to_owned();
        assert_eq!(karaoke.model(), ModelState::Failed { reason });
        assert_eq!(fs::read_dir(folder.path("karaoke/.work")).unwrap().count(), 0);
        *lock(&github.found) = false;
        download(&karaoke, &github).await;
        let reason = "The download failed: the server answered 404.".to_owned();
        assert_eq!(karaoke.model(), ModelState::Failed { reason });
    }

    #[tokio::test]
    async fn removing_stops_a_download_and_deletes_everything() {
        let (karaoke, github, _folder) = setup(MODEL_BYTES).await;
        karaoke.download_model();
        karaoke.remove_all().unwrap();
        assert_eq!(karaoke.model(), ModelState::Missing);
        download(&karaoke, &github).await;
        karaoke.save(&id(1), Body::from(OGG), None).await.unwrap();
        assert_eq!(
            karaoke.setup().unwrap(),
            Setup { model: ModelState::Ready, songs: 1, bytes: 22 }
        );
        karaoke.clear_songs().unwrap();
        assert_eq!(
            karaoke.setup().unwrap(),
            Setup { model: ModelState::Ready, songs: 0, bytes: 0 }
        );
        karaoke.save(&id(1), Body::from(OGG), None).await.unwrap();
        karaoke.remove_all().unwrap();
        assert_eq!(
            karaoke.setup().unwrap(),
            Setup { model: ModelState::Missing, songs: 0, bytes: 0 }
        );
    }

    #[tokio::test]
    async fn instrumentals_are_kept_with_their_song() {
        let (karaoke, _, folder) = setup(MODEL_BYTES).await;
        let local = TrackId::local("0123456789abcdef");
        karaoke.save(&id(1), Body::from(OGG), Some(song(1, "A"))).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        karaoke.save(&local, Body::from(OGG), None).await.unwrap();
        assert!(karaoke.file(&local).unwrap().ends_with("local-0123456789abcdef.ogg"));
        assert_eq!(
            json!(karaoke.ready(&[id(1), id(2)])),
            json!({ "video_00001": { "state": "ready" } })
        );
        // Made before Looptone kept names: the file name gives the id.
        fs::remove_file(folder.path("karaoke/songs/local-0123456789abcdef.json")).unwrap();
        let made: Vec<_> = karaoke.made().unwrap().into_iter().map(|m| (m.id, m.track)).collect();
        assert_eq!(made, [(local, None), (id(1), Some(song(1, "A")))]);
        karaoke.clear_song(&id(1));
        assert_eq!(karaoke.made().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn what_is_not_an_ogg_file_is_refused_and_leaves_nothing() {
        let (karaoke, _, folder) = setup(MODEL_BYTES).await;
        let refused = karaoke.save(&id(1), Body::from("<html>"), None).await;
        assert_eq!(refused, Err(refuse("This isn't an Ogg file.")));
        assert!(karaoke.file(&id(1)).is_none());
        assert_eq!(fs::read_dir(folder.path("karaoke/.work")).unwrap().count(), 0);
    }
}
