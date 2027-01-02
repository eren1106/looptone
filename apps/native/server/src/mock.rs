//! The real server with a made-up library and a made-up internet, for looking at the UI in a
//! browser: no YouTube, no yt-dlp, and silent songs. examples/mock.rs starts it. The tests share
//! its YouTube pages and its silence.

use std::fs;
use std::future::IntoFuture;
use std::net::TcpListener;
use std::path::{Path as FilePath, PathBuf};
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::FutureExt;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::app::{router, App, Outside, Shared};
use crate::catalog::{ARTISTS, SONGS};
use crate::db::now_ms;
use crate::error::{Error, Result};
use crate::files::serve_song;
use crate::karaoke;
use crate::lasting::Wake;
use crate::library::{create_playlist, like, record_play};
use crate::types::{ArtistSummary, Named, PlayReport, TastePicks, Track, TrackId, TrackKind};
use crate::ytdlp::{Output, YtDlp};
use crate::Server;

pub mod page;

const HOUR_MS: i64 = 3_600_000;
const SONG_MS: i64 = 180_000;
/// The yt-dlp that is installed, and the newest one.
const YT_DLP: &str = "2026.01.01";

/// The sound an iPhone picks: three silent minutes of AAC, laid out like YouTube's own files. They say
/// their length twice, in the header and in the parts, and Apple's player can add the two up.
pub(crate) const AAC: &[u8] = include_bytes!("mock/silence.m4a");

/// Songs from Home and some others come without a length, so an iPhone must find it out by itself.
const KNOWN_MS: i64 = if cfg!(target_os = "ios") { 0 } else { SONG_MS };

/// From one letter to far too long, in scripts of different widths: what a layout must survive.
const TITLES: [&str; 6] = [
    "Mock Song",
    "M",
    "Mock Song with a Title That Goes On Well Past the Edge of Any Card (Mock Remix) [Live]",
    "模擬歌曲",
    "MockSongWithoutASingleSpaceToBreakTheLineAnywhereAtAll",
    "모의 노래 그리고 아주 긴 제목",
];
const NAMES: [&str; 3] =
    ["Mock Artist", "Mock Artist and the Extremely Long Mock Orchestra of Mocktown", "模擬歌手"];

fn title(n: usize) -> &'static str {
    TITLES[n % TITLES.len()]
}

fn artist(n: usize) -> Named {
    let name = NAMES.get(n).map_or_else(|| format!("Mock Artist {n}"), |name| (*name).into());
    Named { id: format!("UCmock{n}"), name }
}

fn album(n: usize) -> Named {
    Named { id: format!("MPREmock{n}"), name: format!("{} Album", title(n)) }
}

fn song(n: usize) -> Track {
    let singers = if n % 5 == 4 { vec![n % 7, (n + 1) % 7] } else { vec![n % 7] };
    Track {
        id: TrackId::parse(&format!("mock{n:07}")).expect("11 letters"),
        title: if n < TITLES.len() { title(n).into() } else { format!("{} {n}", title(n)) },
        artists: singers.into_iter().map(artist).collect(),
        album: Some(album(n % 9)),
        duration_ms: KNOWN_MS,
        artwork_url: String::new(),
        kind: TrackKind::OfficialAudio,
    }
}

fn songs(from: usize, count: usize) -> Vec<Track> {
    (from..from + count).map(song).collect()
}

fn song_rows(from: usize, count: usize) -> Vec<Value> {
    songs(from, count).iter().map(page::song_row).collect()
}

fn artist_rows(count: usize) -> Vec<Value> {
    (0..count).map(artist).map(|a| page::artist_row(&a.id, &a.name)).collect()
}

fn made_by(n: usize) -> String {
    format!("Album • {}", artist(n % 7).name)
}

fn album_cards(count: usize) -> Vec<Value> {
    (0..count).map(|n| page::card(&album(n).id, &album(n).name, &made_by(n))).collect()
}

/// The number in a made-up id.
fn number_in(id: &str) -> usize {
    id.trim_start_matches(|c: char| !c.is_ascii_digit()).parse().unwrap_or(0)
}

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

/// A server on a port of its own for as long as the program runs. Answers with its address.
pub async fn serve(app: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
    let address = format!("http://{}", listener.local_addr().expect("an address"));
    tokio::spawn(axum::serve(listener, app).into_future());
    address
}

/// YouTube: any song, artist, album or playlist asked for is there.
async fn youtube(
    Path(what): Path<String>,
    headers: HeaderMap,
    Json(ask): Json<Value>,
) -> Json<Value> {
    let asked = |name: &str| ask[name].as_str().unwrap_or_default();
    Json(match what.as_str() {
        "visitor_id" => json!({ "responseContext": { "visitorData": "mock" } }),
        "search" if asked("params") == SONGS => page::search(song_rows(0, 20)),
        "search" if asked("params") == ARTISTS => page::search(artist_rows(4)),
        "next" => page::queue(&songs(number_in(asked("videoId")), 21)),
        "browse" => browse(asked("browseId")),
        "player" => {
            let host = headers[header::HOST].to_str().unwrap_or_default();
            // The WAV file names no size, so its download goes to yt-dlp, which saves it as what it is.
            let formats = json!([
                { "itag": 251, "url": format!("http://{host}/media"), "mimeType": "audio/wav" },
                { "itag": 140, "url": format!("http://{host}/aac"), "mimeType": "audio/mp4", "contentLength": AAC.len().to_string() },
                { "itag": 136, "url": format!("http://{host}/media"), "mimeType": "video/mp4", "height": 720 },
            ]);
            json!({ "playabilityStatus": { "status": "OK" }, "streamingData": { "adaptiveFormats": formats } })
        }
        _ => json!({}),
    })
}

fn browse(id: &str) -> Value {
    let n = number_in(id);
    match id {
        "FEmusic_explore" => page::explore(song_rows(40, 20), album_cards(6)),
        "FEmusic_charts" => page::country_charts("MOCKTRENDING", artist_rows(24)),
        _ if id.starts_with("UC") => {
            let mut page = page::artist(&artist(n).name, song_rows(n * 10, 10), album_cards(7));
            let list = |n| page::card(&format!("VLPLmock{n}"), title(n), "Playlist • Mock Artist");
            let lists = page::carousel("Playlists", (0..4).map(list).collect());
            page["contents"].as_array_mut().expect("a list").push(lists);
            page
        }
        _ if id.starts_with("MPR") => {
            page::album(&album(n).name, &made_by(n), &artist(n % 7).name, song_rows(n * 12, 12))
        }
        _ => {
            let blocked = vec![page::blocked_row(); 2];
            page::playlist(title(2), "32 songs", [song_rows(60, 30), blocked].concat(), None)
        }
    }
}

/// The sound of every song.
async fn media(State(silence): State<Arc<PathBuf>>, headers: HeaderMap) -> Response {
    let song = serve_song(&silence, &headers).await;
    song.unwrap_or_else(|| StatusCode::NOT_FOUND.into_response())
}

/// LRCLIB: the same words for every song.
async fn lrclib(Path(what): Path<String>) -> Json<Value> {
    let line = |i: usize| {
        let long = " that runs on for long enough to need a second line on any phone";
        let rest = if i.is_multiple_of(4) { long } else { "" };
        format!("[{:02}:{:02}.00]Mock lyric line {i}{rest}\n", i / 15, i * 4 % 60)
    };
    let record = json!({
        "duration": SONG_MS / 1000, "instrumental": false, "plainLyrics": "Mock",
        "syncedLyrics": (0..40).map(line).collect::<String>(),
    });
    Json(if what == "search" { json!([record]) } else { record })
}

async fn outside(silence: PathBuf) -> Outside {
    let internet = Router::new()
        .route("/youtubei/v1/{what}", post(youtube))
        .route("/media", get(media))
        .route("/aac", get(media).with_state(Arc::new(silence.with_extension("m4a"))))
        .route("/lrclib/{what}", get(lrclib))
        .route("/yt-dlp", get(|| async { Json(json!({ "tag_name": YT_DLP })) }))
        .with_state(Arc::new(silence.clone()));
    let internet = serve(internet).await;
    // It says its version, and saves a song when it is given a place for one.
    let yt_dlp = YtDlp::fake(move |args, _| {
        let place = args.iter().skip_while(|arg| *arg != "-o").nth(1);
        let saved = place.map(|place| fs::copy(&silence, place.replace("%(ext)s", "wav")));
        async move {
            saved.transpose()?;
            Ok(Output { out: YT_DLP.into(), err: String::new(), ok: true })
        }
        .boxed()
    });
    let model = karaoke::Model { url: format!("{internet}/model"), sha256: String::new() };
    // The iPhone app is tried on a simulator with the real one: nothing else shows that it runs there.
    let light = if cfg!(target_os = "ios") { karaoke::models().light } else { model.clone() };
    Outside {
        lrclib: format!("{internet}/lrclib"),
        latest_yt_dlp: format!("{internet}/yt-dlp"),
        karaoke_models: karaoke::Each { all: model.clone(), lead: model, light },
        youtube: internet,
        yt_dlp,
        toolbox: None,
        reveal: Box::new(|_| {}),
    }
}

/// Likes, playlists of every length, months of plays, downloads and a music folder.
fn fill(app: &Shared, long_list: usize, music: &FilePath, silence: &FilePath) -> Result<()> {
    let picked = |a: Named| ArtistSummary { id: a.id, name: a.name, artwork_url: String::new() };
    let artists = (0..3).map(artist).map(picked).collect();
    app.taste.save(&TastePicks { languages: vec!["english".into()], artists })?;
    let now = now_ms();
    app.db.write(|c| {
        for n in 0..30 {
            like(c, &song(n), Some(now - n as i64 * HOUR_MS))?;
        }
        let make = |name: &str, songs: &[Track]| {
            create_playlist(c, Some(name), songs, None, now).map(drop)
        };
        make("Mock Usual List", &songs(5, 25))?;
        make("Mock Empty List", &[])?;
        make("Mock Long List", &songs(1000, long_list))?;
        for n in 0..14 {
            make(&format!("{} {n}", title(n)), &songs(n * 3, n))?;
        }
        for n in 0..400 {
            let play = PlayReport {
                track: song(n * n % 60),
                played_at: now - n as i64 * 9 * HOUR_MS,
                ms_listened: SONG_MS,
                position_ms: if n == 0 { 60_000 } else { SONG_MS },
                ended: n != 0,
            };
            record_play(c, &Uuid::new_v4().to_string(), &play)?;
        }
        Ok(())
    })?;
    app.downloads.request(&songs(0, 12), false)?;
    fs::create_dir_all(music)?;
    for n in 0..12 {
        fs::copy(silence, music.join(format!("{} {n}.wav", title(n))))?;
    }
    app.local.set_folders(&[music.display().to_string()])
}

/// A mock server. It fills `data_dir`, which must not hold a library yet. `long_list` is how many
/// songs "Mock Long List" has.
pub async fn server(
    listener: TcpListener,
    data_dir: &FilePath,
    ui_dir: PathBuf,
    long_list: usize,
) -> Result<Server> {
    if data_dir.join("looptone.db").exists() {
        return Err(Error::failed("The mock library needs an empty folder"));
    }
    fs::create_dir_all(data_dir)?;
    let silence = data_dir.join("silence.wav");
    fs::write(&silence, wav(SONG_MS as usize, &[]))?;
    fs::write(silence.with_extension("m4a"), AAC)?;
    let app = App::new(data_dir, "0.0.0".into(), outside(silence.clone()).await)?;
    fill(&app, long_list, &data_dir.join("music"), &silence)?;
    Ok(Server { listener, router: router(app, ui_dir, None), toolbox: None, wake: Wake::default() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempFolder;
    use crate::youtube::http_client;
    use std::time::Duration;

    /// The JSON at this address.
    async fn ask(address: &str) -> Value {
        let answer = http_client().unwrap().get(address).send().await.unwrap();
        assert!(answer.status().is_success(), "{address} answered {}", answer.status());
        serde_json::from_slice(&answer.bytes().await.unwrap()).unwrap()
    }

    #[tokio::test]
    async fn every_screen_has_something_to_show() {
        let folder = TempFolder::new();
        let (data, ui) = (folder.path("data"), folder.path("ui"));
        let start = |listener| server(listener, &data, ui.clone(), 200);
        let listener = crate::listen(0).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(start(listener).await.unwrap().run());
        let get = |path: &str| {
            let address = format!("{base}{path}");
            async move { ask(&address).await }
        };
        let count = |list: &Value| list.as_array().unwrap().len();

        // The library.
        let lists = get("/api/playlists").await;
        let long = lists.as_array().unwrap().iter().find(|list| list["name"] == "Mock Long List");
        assert_eq!((count(&lists), count(&long.unwrap()["trackIds"])), (17, 200));
        assert_eq!(count(&get("/api/likes").await), 30);
        assert_eq!(get("/api/stats/all").await["plays"], 400);
        assert_eq!(get("/api/plays/last").await["positionMs"], 60_000);
        for (path, list) in [("/api/downloads", ""), ("/api/local", "/tracks")] {
            for tries in 0.. {
                let found = get(path).await;
                let songs = found.pointer(list).unwrap();
                let done = |song: &Value| path == "/api/local" || song["status"]["state"] == "done";
                if count(songs) == 12 && songs.as_array().unwrap().iter().all(done) {
                    break;
                }
                assert!(tries < 200, "{found}");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }

        // YouTube, LRCLIB and yt-dlp.
        let found = get("/api/search?q=mock").await;
        assert_eq!((&found["songs"][0], count(&found["artists"])), (&json!(song(0)), 4));
        let artist = get("/api/artist/UCmock1").await;
        assert_eq!((count(&artist["topSongs"]), count(&artist["albums"])), (10, 7));
        assert_eq!(count(&artist["playlists"]), 4);
        assert_eq!(get("/api/album/MPREmock2").await["tracks"][0], json!(song(24)));
        assert_eq!(get("/api/song/mock0000007").await, json!(song(7)));
        assert_eq!(get("/api/up-next/mock0000007").await[0], json!(song(8)));
        assert_eq!(count(&get("/api/charts").await["trending"]), 30);
        let link = "https://youtube.com/playlist?list=PLmockmockmock";
        let import = get(&format!("/api/import/preview?url={link}")).await;
        assert_eq!((count(&import["tracks"]), &import["skipped"]), (30, &json!(2)));
        assert_ne!(get("/api/radio/list/liked").await, json!([]));
        assert_eq!(count(&get("/api/lyrics/mock0000001").await["lines"]), 40);
        assert_eq!(get("/api/tools/yt-dlp").await["outdated"], false);
        for kind in ["stream", "video"] {
            let song = http_client().unwrap().get(format!("{base}/{kind}/mock0000100"));
            let sound = song.header("range", "bytes=0-3").send().await.unwrap();
            assert_eq!(sound.bytes().await.unwrap(), &b"RIFF"[..], "{kind}");
        }

        // It never writes into a library that is there already.
        assert!(start(crate::listen(0).unwrap()).await.is_err());
    }
}
