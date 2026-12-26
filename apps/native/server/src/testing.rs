//! What the tests share: mock songs, dice, folders, and stand-ins for YouTube and yt-dlp.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::future::IntoFuture;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::FutureExt;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};
use tower::ServiceExt;
use uuid::Uuid;

use crate::app::{router, App, Outside, Shared};
use crate::error::Result;
use crate::jobs::lock;
use crate::karaoke;
use crate::types::{Named, Track, TrackId, TrackKind};
use crate::youtube::{http_client, Youtube};
use crate::ytdlp::{OnLine, Output, YtDlp};

/// The id of mock song `n`.
pub fn id(n: usize) -> TrackId {
    TrackId::parse(&format!("video_{n:05}")).unwrap()
}

/// Mock song `n`, 200 seconds long.
pub fn song(n: usize, artist: &str) -> Track {
    Track {
        id: id(n),
        title: format!("Mock Song {n}"),
        artists: vec![Named { id: format!("UC{artist}"), name: artist.into() }],
        album: None,
        duration_ms: 200_000,
        artwork_url: format!("https://img.test/{n}.jpg"),
        kind: TrackKind::OfficialAudio,
    }
}

/// Random numbers that come out the same on every run.
pub struct Dice(pub u64);

impl Dice {
    /// A number from 0 to `sides` - 1.
    pub fn roll(&mut self, sides: usize) -> usize {
        self.0 =
            self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as usize % sides
    }
}

/// A folder for one test. It goes when the test's thread ends, not when the test drops it: until
/// then what the test left running keeps its library open, and Windows won't delete an open file.
pub struct TempFolder(PathBuf);

struct Folders(RefCell<Vec<PathBuf>>);

thread_local! {
    static FOLDERS: Folders = const { Folders(RefCell::new(Vec::new())) };
}

impl Drop for Folders {
    fn drop(&mut self) {
        for folder in self.0.take() {
            let _ = fs::remove_dir_all(folder);
        }
    }
}

impl TempFolder {
    pub fn new() -> TempFolder {
        let folder = std::env::temp_dir().join(format!("looptone-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&folder).unwrap();
        FOLDERS.with(|folders| folders.0.borrow_mut().push(folder.clone()));
        TempFolder(folder)
    }

    pub fn path(&self, name: &str) -> PathBuf {
        name.split('/').fold(self.0.clone(), |path, part| path.join(part))
    }

    pub fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.path(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        path
    }
}

/// All an answer's bytes.
pub async fn read(answer: Response) -> Vec<u8> {
    axum::body::to_bytes(answer.into_body(), usize::MAX).await.unwrap().to_vec()
}

/// A 1×1 picture.
pub const PNG: &[u8] =
    b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\x06\0\0\0\x1f\x15\xc4\x89\
\0\0\0\rIDATx\xdacd\xf8\xcfP\x0f\0\x03\x86\x01\x80Z4}k\0\0\0\0IEND\xaeB`\x82";

/// A silent WAV file (8 kHz) with these tags: INAM is the title, IART the artist.
pub fn wav(ms: usize, info: &[(&str, &str)]) -> Vec<u8> {
    let chunk = |id: &str, data: &[u8]| {
        let mut chunk = [id.as_bytes(), &(data.len() as u32).to_le_bytes(), data].concat();
        chunk.resize(chunk.len().next_multiple_of(2), 0);
        chunk
    };
    // PCM, one channel, 8000 samples of 2 bytes a second, 16 bits each.
    let format =
        [&[1, 0, 1, 0][..], &8000_u32.to_le_bytes(), &16_000_u32.to_le_bytes(), &[2, 0, 16, 0]]
            .concat();
    let tags: Vec<u8> =
        info.iter().flat_map(|(id, text)| chunk(id, format!("{text}\0").as_bytes())).collect();
    let mut body =
        [b"WAVE", &chunk("fmt ", &format)[..], &chunk("data", &vec![0; ms * 16])].concat();
    if !tags.is_empty() {
        body.extend(chunk("LIST", &[b"INFO", &tags[..]].concat()));
    }
    chunk("RIFF", &body)
}

/// A silent MP3 file (128 kbps, 44.1 kHz) with an ID3v2.3 tag.
pub fn mp3(title: &str, artist: &str, album: &str, cover: &[u8]) -> Vec<u8> {
    let frame = |id: &str, data: &[u8]| {
        [id.as_bytes(), &(data.len() as u32).to_be_bytes(), &[0, 0], data].concat()
    };
    let text = |id: &str, text: &str| frame(id, &[&[0], text.as_bytes()].concat());
    let picture = frame("APIC", &[b"\0image/png\0\x03\0", cover].concat());
    let frames = [text("TIT2", title), text("TPE1", artist), text("TALB", album), picture].concat();
    let size = [21, 14, 7, 0].map(|shift| (frames.len() >> shift) as u8 & 127);
    let mut audio = [vec![0xff, 0xfb, 0x90, 0x64], vec![0; 413]].concat().repeat(20);
    let mut file = [b"ID3\x03\0\0", &size[..], &frames].concat();
    file.append(&mut audio);
    file
}

/// Wait until `check` passes, for up to 5 s.
pub async fn until(check: impl Fn() -> bool) {
    for _ in 0..1000 {
        if check() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("timed out waiting");
}

/// One run of the stand-in for yt-dlp. The test says how it goes.
pub struct Run {
    pub args: Vec<String>,
    on_line: OnLine,
    answer: oneshot::Sender<Result<Output>>,
}

impl Run {
    /// Print a line.
    pub fn say(&mut self, line: &str) {
        (self.on_line)(line);
    }

    /// Print `out` and end well.
    pub fn end(self, out: &str) {
        let _ = self.answer.send(Ok(Output { out: out.into(), err: String::new(), ok: true }));
    }

    /// Save `bytes` where -o says, and end well.
    pub fn save(self, bytes: &[u8], extension: &str) {
        let output = self.args.iter().skip_while(|arg| *arg != "-o").nth(1).unwrap();
        fs::write(output.replace("%(ext)s", extension), bytes).unwrap();
        self.end("");
    }

    /// Print `err` and end badly.
    pub fn fail(self, err: &str) {
        let _ = self.answer.send(Ok(Output { out: String::new(), err: err.into(), ok: false }));
    }

    /// Whether Looptone has stopped it.
    pub fn stopped(&self) -> bool {
        self.answer.is_closed()
    }
}

pub type Runs = mpsc::UnboundedReceiver<Run>;

/// A yt-dlp whose every run waits for the test.
pub fn fake_yt_dlp() -> (YtDlp, Runs) {
    let (runs, heard) = mpsc::unbounded_channel();
    let run = move |args, on_line| {
        let (answer, ended) = oneshot::channel();
        let _ = runs.send(Run { args, on_line, answer });
        async move { ended.await? }.boxed()
    };
    (YtDlp::fake(run), heard)
}

/// A server on a port of its own for as long as the test runs. Answers with its address.
pub async fn serve(app: Router) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(axum::serve(listener, app).into_future());
    address
}

#[derive(Default)]
pub struct Tube {
    songs: HashMap<String, Vec<u8>>,
    /// The answers to every other question: its kind ("search", "browse", "next"), words that are
    /// in it, and the page.
    pub answers: Vec<(String, String, Value)>,
    /// Every question so far, with its kind.
    pub asked: Vec<(String, Value)>,
    /// Every range asked of a song.
    pub ranges: Vec<String>,
    /// Serve no byte of a song from here on.
    cut_at: Option<usize>,
    /// Serve at most this much of a song in one answer.
    pub at_once: Option<usize>,
    /// The address YouTube sees this computer at. It goes into every link.
    pub ip: String,
    /// Songs refused with this status, and how many more times.
    refuse: Option<(u16, u32)>,
    links: u32,
}

/// A stand-in for YouTube. It knows the songs and the pages the test puts in it.
#[derive(Clone)]
pub struct FakeYoutube {
    pub base: String,
    tube: Arc<Mutex<Tube>>,
}

pub async fn fake_youtube() -> FakeYoutube {
    let tube = Arc::new(Mutex::new(Tube { ip: "1.1.1.1".into(), ..Tube::default() }));
    let app = Router::new()
        .route("/youtubei/v1/{what}", post(answer))
        .route("/media/{id}", get(media))
        .with_state(tube.clone());
    FakeYoutube { base: serve(app).await, tube }
}

impl FakeYoutube {
    pub fn client(&self) -> Arc<Youtube> {
        Arc::new(Youtube::at(http_client().unwrap(), &self.base))
    }

    pub fn tube(&self) -> std::sync::MutexGuard<'_, Tube> {
        lock(&self.tube)
    }

    /// Offer mock song `n` with these bytes.
    pub fn put(&self, n: usize, bytes: &[u8]) {
        self.tube().songs.insert(id(n).to_string(), bytes.to_vec());
    }

    /// Answer questions of this kind that hold `words` with `page`.
    pub fn page(&self, what: &str, words: &str, page: Value) {
        self.tube().answers.push((what.into(), words.into(), page));
    }

    pub fn cut_at(&self, bytes: usize) {
        self.tube().cut_at = Some(bytes);
    }

    /// Refuse songs with `status`, `times` times.
    pub fn refuse(&self, status: u16, times: u32) {
        self.tube().refuse = Some((status, times));
    }
}

async fn answer(
    State(tube): State<Arc<Mutex<Tube>>>,
    Path(what): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut tube = lock(&tube);
    tube.asked.push((what.clone(), body.clone()));
    if what == "visitor_id" {
        return Json(json!({ "responseContext": { "visitorData": "mock-visitor" } }))
            .into_response();
    }
    if what != "player" {
        let question = body.to_string();
        let page =
            tube.answers.iter().find(|(kind, words, _)| *kind == what && question.contains(words));
        return page.map_or(StatusCode::NOT_FOUND.into_response(), |(.., page)| {
            Json(page).into_response()
        });
    }
    let id = body["videoId"].as_str().unwrap_or_default();
    let Some(size) = tube.songs.get(id).map(Vec::len) else {
        return Json(json!({ "playabilityStatus": { "status": "ERROR", "reason": "Mock gone" } }))
            .into_response();
    };
    tube.links += 1;
    let host = headers[header::HOST].to_str().unwrap();
    let url =
        format!("http://{host}/media/{id}?expire=99999999999&ip={}&n={}", tube.ip, tube.links);
    let formats = json!([
        { "itag": 251, "url": url, "mimeType": "audio/webm; codecs=\"opus\"", "bitrate": 130_000,
          "contentLength": size.to_string(), "loudnessDb": -3.5 },
        { "itag": 136, "url": format!("{url}&video"), "mimeType": "video/mp4; codecs=\"avc1\"", "height": 720 },
    ]);
    let streaming = json!({ "adaptiveFormats": formats });
    Json(json!({ "playabilityStatus": { "status": "OK" }, "streamingData": streaming }))
        .into_response()
}

async fn media(
    State(tube): State<Arc<Mutex<Tube>>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let mut tube = lock(&tube);
    let range = headers[header::RANGE].to_str().unwrap().to_owned();
    tube.ranges.push(range.clone());
    if let Some((status, times)) = &mut tube.refuse {
        if *times > 0 {
            *times -= 1;
            return StatusCode::from_u16(*status).unwrap().into_response();
        }
    }
    let song = &tube.songs[&id];
    let (from, to) = range.strip_prefix("bytes=").unwrap().split_once('-').unwrap();
    let from: usize = from.parse().unwrap();
    let end = to.parse().map_or(song.len(), |to: usize| to + 1);
    let limit = tube.at_once.map_or(end, |most| from + most).min(tube.cut_at.unwrap_or(end));
    let served = song[from.min(end)..end.min(limit).max(from.min(end))].to_vec();
    let headers = [
        (header::CONTENT_TYPE, "audio/webm".to_owned()),
        (header::CONTENT_RANGE, format!("bytes {from}-{}/{}", end - 1, song.len())),
    ];
    (StatusCode::PARTIAL_CONTENT, headers, served).into_response()
}

/// The whole server, in a folder of its own and with stand-ins for everything outside it.
pub struct Setup {
    pub app: Shared,
    pub folder: TempFolder,
    pub youtube: FakeYoutube,
    pub runs: Runs,
    router: Router,
    revealed: Arc<Mutex<Vec<PathBuf>>>,
}

pub async fn app() -> Setup {
    let (folder, youtube, (yt_dlp, runs)) =
        (TempFolder::new(), fake_youtube().await, fake_yt_dlp());
    folder.write("ui/index.html", b"the page");
    let revealed: Arc<Mutex<Vec<PathBuf>>> = Arc::default();
    let shown = revealed.clone();
    let nowhere = format!("{}/nowhere", youtube.base);
    let model = karaoke::Model { url: nowhere.clone(), sha256: String::new() };
    let outside = Outside {
        youtube: youtube.base.clone(),
        lrclib: "http://no-such-host.invalid".into(),
        latest_yt_dlp: nowhere.clone(),
        karaoke_models: karaoke::Each { all: model.clone(), lead: model },
        yt_dlp,
        toolbox: None,
        reveal: Box::new(move |path| lock(&shown).push(path.to_owned())),
    };
    let app = App::new(&folder.path("data"), "9.9.9".into(), outside).unwrap();
    let router = router(app.clone(), folder.path("ui"), None);
    Setup { app, folder, youtube, runs, router, revealed }
}

impl Setup {
    pub async fn send(
        &self,
        method: Method,
        path: &str,
        headers: &[(&str, &str)],
        body: &str,
    ) -> Response {
        let mut request = Request::builder().method(method).uri(path);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        self.router
            .clone()
            .oneshot(request.body(Body::from(body.to_owned())).unwrap())
            .await
            .unwrap()
    }

    /// Send `body` as JSON. Null sends none.
    async fn send_json(&self, method: Method, path: &str, body: Value) -> Response {
        let body = if body.is_null() { String::new() } else { body.to_string() };
        self.send(method, path, &[("content-type", "application/json")], &body).await
    }

    pub async fn status(&self, method: Method, path: &str, body: Value) -> u16 {
        self.send_json(method, path, body).await.status().as_u16()
    }

    /// The JSON of an answer that must be a good one.
    pub async fn ok(&self, method: Method, path: &str, body: Value) -> Value {
        let answer = self.send_json(method, path, body).await;
        let status = answer.status();
        let body = read(answer).await;
        assert!(
            status.is_success(),
            "{path} answered {status}: {}",
            String::from_utf8_lossy(&body)
        );
        serde_json::from_slice(&body).unwrap()
    }

    pub async fn get(&self, path: &str) -> Value {
        self.ok(Method::GET, path, Value::Null).await
    }

    /// The files shown in the file manager.
    pub fn revealed(&self) -> std::sync::MutexGuard<'_, Vec<PathBuf>> {
        lock(&self.revealed)
    }
}

/// YouTube Music's pages, cut down to what Looptone reads of them.
pub mod page {
    use super::*;

    fn text(text: &str) -> Value {
        json!({ "runs": [{ "text": text }] })
    }

    /// A run of text that opens a page.
    pub fn link(text: &str, id: &str) -> Value {
        json!({ "text": text, "navigationEndpoint": opens(id) })
    }

    fn opens(id: &str) -> Value {
        json!({ "browseEndpoint": { "browseId": id } })
    }

    fn picture(url: &str) -> Value {
        json!({ "thumbnails": [{ "url": url, "width": 60 }] })
    }

    fn column(text: &Value) -> Value {
        json!({ "musicResponsiveListItemFlexColumnRenderer": { "text": text } })
    }

    fn credits(song: &Track) -> Vec<Value> {
        let artists = song.artists.iter();
        artists
            .map(|a| if a.id.is_empty() { json!({ "text": a.name }) } else { link(&a.name, &a.id) })
            .collect()
    }

    fn length(song: &Track) -> String {
        format!("{}:{:02}", song.duration_ms / 60_000, song.duration_ms / 1000 % 60)
    }

    pub fn song_row(song: &Track) -> Value {
        let kind = if song.kind == TrackKind::OfficialAudio { "ATV" } else { "OMV" };
        let config = json!({ "watchEndpointMusicConfig": { "musicVideoType": format!("MUSIC_VIDEO_TYPE_{kind}") } });
        let plays = json!({ "watchEndpoint": { "watchEndpointMusicSupportedConfigs": config } });
        let mut line = credits(song);
        line.extend([json!({ "text": " • " }), json!({ "text": length(song) })]);
        json!({ "musicResponsiveListItemRenderer": {
            "playlistItemData": { "videoId": song.id },
            "flexColumns": [
                column(&json!({ "runs": [{ "text": song.title, "navigationEndpoint": plays }] })),
                column(&json!({ "runs": line })),
            ],
            "thumbnail": { "musicThumbnailRenderer": { "thumbnail": picture(&song.artwork_url) } },
        } })
    }

    /// A playlist entry that can't be played.
    pub fn blocked_row() -> Value {
        json!({ "musicResponsiveListItemRenderer": { "flexColumns": [column(&text("Mock Blocked"))] } })
    }

    pub fn artist_row(id: &str, name: &str) -> Value {
        json!({ "musicResponsiveListItemRenderer": {
            "flexColumns": [column(&text(name))], "navigationEndpoint": opens(id),
        } })
    }

    pub fn card(id: &str, title: &str, subtitle: &str) -> Value {
        json!({ "musicTwoRowItemRenderer": {
            "title": text(title), "subtitle": text(subtitle), "navigationEndpoint": opens(id),
        } })
    }

    pub fn shelf(title: &str, rows: Vec<Value>) -> Value {
        json!({ "musicShelfRenderer": { "title": text(title), "contents": rows } })
    }

    pub fn carousel(title: &str, items: Vec<Value>) -> Value {
        let header = json!({ "musicCarouselShelfBasicHeaderRenderer": { "title": text(title) } });
        json!({ "musicCarouselShelfRenderer": { "header": header, "contents": items } })
    }

    pub fn search(rows: Vec<Value>) -> Value {
        json!({ "contents": [shelf("Songs", rows)] })
    }

    /// A search without a filter, whose top result opens a page of this kind ("ARTIST", "ALBUM").
    pub fn top_result(id: &str, title: &str, kind: &str) -> Value {
        let config = json!({ "pageType": format!("MUSIC_PAGE_TYPE_{kind}") });
        let mut opens = opens(id);
        opens["browseEndpoint"]["browseEndpointContextSupportedConfigs"] =
            json!({ "browseEndpointContextMusicConfig": config });
        json!({ "contents": [{ "musicCardShelfRenderer": { "title": text(title), "onTap": opens } }] })
    }

    pub fn artist(name: &str, top_songs: Vec<Value>, albums: Vec<Value>) -> Value {
        json!({
            "header": { "musicImmersiveHeaderRenderer": { "title": text(name) } },
            "contents": [shelf("Top songs", top_songs), carousel("Albums", albums)],
        })
    }

    /// The page asked about first, and the songs after it.
    pub fn queue(songs: &[Track]) -> Value {
        let entry = |song: &Track| {
            json!({ "playlistPanelVideoRenderer": {
                "videoId": song.id, "title": text(&song.title), "longBylineText": { "runs": credits(song) },
                "lengthText": text(&length(song)), "thumbnail": picture(&song.artwork_url),
            } })
        };
        json!({ "contents": { "playlistPanelRenderer": { "contents": songs.iter().map(entry).collect::<Vec<_>>() } } })
    }

    pub fn explore(trending: &[Track]) -> Value {
        json!({ "contents": [carousel("Trending", trending.iter().map(song_row).collect())] })
    }

    pub fn country_charts(trending_list: &str, top_artists: &[&str]) -> Value {
        let trending = card(&format!("VL{trending_list}"), "Trending 20", "");
        let artists = top_artists.iter().map(|id| artist_row(id, "Mock Artist")).collect();
        json!({ "contents": [carousel("Video charts", vec![trending]), carousel("Top artists", artists)] })
    }

    /// A page of a playlist. `next` is the key to the one after it.
    pub fn playlist(name: &str, counted: &str, mut rows: Vec<Value>, next: Option<&str>) -> Value {
        if let Some(key) = next {
            let token = json!({ "continuationCommand": { "token": key } });
            rows.push(json!({ "continuationItemRenderer": { "continuationEndpoint": token } }));
        }
        let header = json!({ "title": text(name), "secondSubtitle": text(counted) });
        json!({
            "header": { "musicResponsiveHeaderRenderer": header },
            "contents": { "musicPlaylistShelfRenderer": { "contents": rows } },
        })
    }
}
