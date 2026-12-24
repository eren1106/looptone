//! Karaoke: songs played without the singer. The page removes the vocals itself, on the computer's
//! graphics card; the server keeps what that needs: the models, downloaded only when the owner asks,
//! and the instrumentals the page sends back once made.
//!
//! The folder: `models` holds the model that takes all vocals out, `songs` the instrumentals made
//! with it, and `.work` whatever is still arriving, so that a half file is never served or mistaken
//! for a whole one. `lead` holds the same three for the model that takes only the lead singer out.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use axum::body::Body;
use axum::http::StatusCode;
use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::error::{Error, Result};
use crate::fetch::fetch;
use crate::jobs::{lock, Transfer};
use crate::types::{parse_track, Track, TrackId};

/// The voices karaoke takes out: all of them, or the lead singer's, which keeps the backing vocals.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Voices {
    All,
    Lead,
}

/// One for each of the [`Voices`].
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Each<T> {
    pub all: T,
    pub lead: T,
}

/// A model that takes voices out: the address Ultimate Vocal Remover publishes it at, and the
/// fingerprint of the file Looptone was built on.
#[derive(Clone, Debug)]
pub struct Model {
    pub url: String,
    pub sha256: String,
}

/// The page's half is packages/core/src/karaoke.ts.
pub fn models() -> Each<Model> {
    let model = |name: &str, sha256: &str| Model {
        url: format!(
            "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/{name}"
        ),
        sha256: sha256.into(),
    };
    Each {
        all: model(
            "UVR-MDX-NET-Inst_HQ_4.onnx",
            "3c4b5b9b05090fdf238f38ba5046813982d50e2a652e9cb3324ea79720c3c9c8",
        ),
        lead: model(
            "UVR_MDXNET_KARA_2.onnx",
            "bf32e15105a09c0f7dddd2b67346146334d6f3ecb399ed7638eba2ab07cbf5f4",
        ),
    }
}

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

/// A model, and the instrumentals made with it so far with the space they take.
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
    /// The voices that were taken out.
    pub voices: Voices,
    pub track: Option<Track>,
    pub bytes: u64,
    pub made_at: i64,
}

#[derive(Default)]
struct Download {
    running: Option<Arc<Transfer>>,
    failure: Option<String>,
}

/// One model, and the instrumentals made with it.
pub struct Remover {
    voices: Voices,
    models: PathBuf,
    songs: PathBuf,
    work: PathBuf,
    http: Client,
    source: Model,
    download: Mutex<Download>,
}

pub struct Karaoke(Each<Arc<Remover>>);

impl Karaoke {
    /// `folder` is Looptone's own.
    pub fn new(folder: &Path, http: &Client, models: Each<Model>) -> Result<Karaoke> {
        let Each { all, lead } = models;
        Ok(Karaoke(Each {
            all: Remover::new(Voices::All, folder, http.clone(), all)?,
            lead: Remover::new(Voices::Lead, &folder.join("lead"), http.clone(), lead)?,
        }))
    }

    /// What takes these voices out.
    pub fn of(&self, voices: Voices) -> &Arc<Remover> {
        match voices {
            Voices::All => &self.0.all,
            Voices::Lead => &self.0.lead,
        }
    }

    pub fn setup(&self) -> Result<Each<Setup>> {
        Ok(Each { all: self.0.all.setup()?, lead: self.0.lead.setup()? })
    }

    /// Every instrumental made, the newest first.
    pub fn made(&self) -> Result<Vec<Made>> {
        let mut list = self.0.all.made()?;
        list.extend(self.0.lead.made()?);
        list.sort_by_key(|made| std::cmp::Reverse(made.made_at));
        Ok(list)
    }

    /// The voices each of these songs was already made without. The others are left out.
    pub fn ready(&self, ids: &[TrackId]) -> BTreeMap<TrackId, Vec<Voices>> {
        let made = |id: &TrackId| -> Vec<Voices> {
            let voices = [Voices::All, Voices::Lead].into_iter();
            voices.filter(|voices| self.of(*voices).file(id).is_some()).collect()
        };
        let songs = ids.iter().map(|id| (id.clone(), made(id)));
        songs.filter(|(_, voices)| !voices.is_empty()).collect()
    }

    /// Delete every instrumental. The models stay.
    pub fn clear_songs(&self) -> Result<()> {
        self.0.all.clear_songs()?;
        self.0.lead.clear_songs()
    }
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

impl Remover {
    fn new(voices: Voices, folder: &Path, http: Client, source: Model) -> Result<Arc<Remover>> {
        let [models, songs, work] = ["models", "songs", ".work"].map(|name| folder.join(name));
        let _ = fs::remove_dir_all(&work);
        fs::create_dir_all(&songs)?;
        fs::create_dir_all(&work)?;
        let download = Mutex::default();
        Ok(Arc::new(Remover { voices, models, songs, work, http, source, download }))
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

    fn setup(&self) -> Result<Setup> {
        let files = self.files()?;
        Ok(Setup {
            model: self.model(),
            songs: files.len(),
            bytes: files.iter().map(|f| f.1).sum(),
        })
    }

    /// Where the model goes, under the name it is published by.
    fn model_path(&self) -> PathBuf {
        self.models.join(self.source.url.rsplit('/').next().unwrap_or_default())
    }

    /// The model, for the page to run. None until it is downloaded.
    pub fn model_file(&self) -> Option<PathBuf> {
        Some(self.model_path()).filter(|path| path.exists())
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
        let into = self.work_file();
        let Model { url, sha256 } = &self.source;
        let on_percent = |percent| transfer.set_percent(percent);
        fetch(&self.http, url, sha256, "model", &into.0, on_percent).await?;
        fs::create_dir_all(&self.models)?;
        Ok(fs::rename(&into.0, self.model_path())?)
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
    fn clear_songs(&self) -> Result<()> {
        for entry in fs::read_dir(&self.songs)?.flatten() {
            let _ = fs::remove_file(entry.path());
        }
        Ok(())
    }

    pub fn clear_song(&self, id: &TrackId) {
        let _ = fs::remove_file(self.song(id));
        let _ = fs::remove_file(self.note(id));
    }

    /// Every instrumental made.
    fn made(&self) -> Result<Vec<Made>> {
        let voices = self.voices;
        let made = |(name, bytes, made_at): (String, u64, i64)| {
            // One made before names were kept, or whose note is damaged, is still listed.
            let note = fs::read(self.songs.join(format!("{name}.json"))).unwrap_or_default();
            let note: Value = serde_json::from_slice(&note).unwrap_or_default();
            let id = note["id"].as_str().and_then(TrackId::parse).or_else(|| id_of(&name))?;
            Some(Made { id, voices, track: parse_track(&note["track"]), bytes, made_at })
        };
        Ok(self.files()?.into_iter().filter_map(made).collect())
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
    use sha2::{Digest, Sha256};
    use tokio::sync::Notify;

    const MODEL_BYTES: &[u8] = b"mock model bytes";
    const OGG: &[u8] = b"OggS mock instrumental";

    struct Github {
        half: Notify,
        rest: Notify,
        found: Mutex<bool>,
    }

    /// A stand-in for GitHub that lets the model through in two parts.
    async fn setup(expected: &[u8]) -> (Karaoke, Arc<Github>, TempFolder) {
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
        let model = Model { url, sha256 };
        let models = Each { all: model.clone(), lead: model };
        let karaoke =
            Karaoke::new(&folder.path("karaoke"), &http_client().unwrap(), models).unwrap();
        (karaoke, github, folder)
    }

    async fn download(remover: &Arc<Remover>, github: &Github) {
        remover.download_model();
        github.half.notify_one();
        github.rest.notify_one();
        until(|| !matches!(remover.model(), ModelState::Downloading { .. })).await;
    }

    #[tokio::test]
    async fn the_model_downloads_when_asked_with_its_progress() {
        let (karaoke, github, _folder) = setup(MODEL_BYTES).await;
        let all = karaoke.of(Voices::All);
        assert_eq!(all.setup().unwrap(), Setup { model: ModelState::Missing, songs: 0, bytes: 0 });
        all.download_model();
        assert_eq!(all.model(), ModelState::Downloading { percent: 0 });
        github.half.notify_one();
        until(|| all.model() == ModelState::Downloading { percent: 50 }).await;
        assert!(all.model_file().is_none());
        github.rest.notify_one();
        until(|| all.model() == ModelState::Ready).await;
        assert_eq!(fs::read(all.model_file().unwrap()).unwrap(), MODEL_BYTES);
    }

    #[tokio::test]
    async fn a_wrong_or_missing_model_says_so_and_can_be_tried_again() {
        let (karaoke, github, folder) = setup(b"another file").await;
        let all = karaoke.of(Voices::All);
        download(all, &github).await;
        let reason =
            "The downloaded model isn't the expected file, so it was thrown away.".to_owned();
        assert_eq!(all.model(), ModelState::Failed { reason });
        assert_eq!(fs::read_dir(folder.path("karaoke/.work")).unwrap().count(), 0);
        *lock(&github.found) = false;
        download(all, &github).await;
        let reason = "The download failed: the server answered 404.".to_owned();
        assert_eq!(all.model(), ModelState::Failed { reason });
    }

    #[tokio::test]
    async fn removing_stops_a_download_and_deletes_everything() {
        let (karaoke, github, _folder) = setup(MODEL_BYTES).await;
        let all = karaoke.of(Voices::All);
        all.download_model();
        all.remove_all().unwrap();
        assert_eq!(all.model(), ModelState::Missing);
        download(all, &github).await;
        all.save(&id(1), Body::from(OGG), None).await.unwrap();
        assert_eq!(all.setup().unwrap(), Setup { model: ModelState::Ready, songs: 1, bytes: 22 });
        all.clear_songs().unwrap();
        assert_eq!(all.setup().unwrap(), Setup { model: ModelState::Ready, songs: 0, bytes: 0 });
        all.save(&id(1), Body::from(OGG), None).await.unwrap();
        all.remove_all().unwrap();
        assert_eq!(all.setup().unwrap(), Setup { model: ModelState::Missing, songs: 0, bytes: 0 });
    }

    #[tokio::test]
    async fn instrumentals_are_kept_with_their_song() {
        let (karaoke, _, folder) = setup(MODEL_BYTES).await;
        let all = karaoke.of(Voices::All);
        let local = TrackId::local("0123456789abcdef");
        all.save(&id(1), Body::from(OGG), Some(song(1, "A"))).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        all.save(&local, Body::from(OGG), None).await.unwrap();
        assert!(all.file(&local).unwrap().ends_with("local-0123456789abcdef.ogg"));
        assert_eq!(json!(karaoke.ready(&[id(1), id(2)])), json!({ "video_00001": ["all"] }));
        // Made before Looptone kept names: the file name gives the id.
        fs::remove_file(folder.path("karaoke/songs/local-0123456789abcdef.json")).unwrap();
        let made: Vec<_> = karaoke.made().unwrap().into_iter().map(|m| (m.id, m.track)).collect();
        assert_eq!(made, [(local, None), (id(1), Some(song(1, "A")))]);
        all.clear_song(&id(1));
        assert_eq!(karaoke.made().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn what_is_not_an_ogg_file_is_refused_and_leaves_nothing() {
        let (karaoke, _, folder) = setup(MODEL_BYTES).await;
        let all = karaoke.of(Voices::All);
        let refused = all.save(&id(1), Body::from("<html>"), None).await;
        assert_eq!(refused, Err(refuse("This isn't an Ogg file.")));
        assert!(all.file(&id(1)).is_none());
        assert_eq!(fs::read_dir(folder.path("karaoke/.work")).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn the_lead_singer_has_a_model_and_songs_of_its_own() {
        let (karaoke, github, folder) = setup(MODEL_BYTES).await;
        let (all, lead) = (karaoke.of(Voices::All), karaoke.of(Voices::Lead));
        all.save(&id(1), Body::from(OGG), None).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        lead.save(&id(1), Body::from(OGG), None).await.unwrap();
        lead.save(&id(2), Body::from(OGG), None).await.unwrap();
        let ready = json!(karaoke.ready(&[id(1), id(2)]));
        assert_eq!(ready, json!({ "video_00001": ["all", "lead"], "video_00002": ["lead"] }));
        assert_eq!(karaoke.made().unwrap().last().unwrap().voices, Voices::All);
        download(lead, &github).await;
        assert!(folder.path("karaoke/lead/models/model").exists());
        let each = karaoke.setup().unwrap();
        assert_eq!((each.all.model, each.lead.model), (ModelState::Missing, ModelState::Ready));
        // Taking one away leaves the other.
        lead.remove_all().unwrap();
        assert_eq!(json!(karaoke.ready(&[id(1), id(2)])), json!({ "video_00001": ["all"] }));
        karaoke.clear_songs().unwrap();
        assert!(karaoke.made().unwrap().is_empty());
    }
}
