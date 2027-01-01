//! Asking YouTube: the API its own pages and apps use ("InnerTube"). No account and no key.

use std::sync::Mutex;
use std::time::Duration;

use reqwest::{Client, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{Error, Result};
use crate::jobs::lock;
use crate::pages;
use crate::types::VideoId;

pub const YOUTUBE: &str = "https://www.youtube.com";

/// An app YouTube knows. Each gets its own view of YouTube.
struct App {
    name: &'static str,
    /// The app's number, which goes in a header.
    number: &'static str,
    version: &'static str,
    agent: &'static str,
    /// What the app says of the device it runs on.
    device: &'static [(&'static str, &'static str)],
    /// Long enough for a slow phone. A request that has a backup gets less.
    patience: Duration,
}

const CHROME: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const SAFARI: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

/// YouTube Music's website.
const MUSIC: App = App {
    name: "WEB_REMIX",
    number: "67",
    version: "1.20250219.01.00",
    agent: CHROME,
    device: &[],
    patience: Duration::from_secs(20),
};

/// YouTube's own website.
const WEB: App = App { name: "WEB", number: "1", version: "2.20250222.10.00", ..MUSIC };

/// YouTube on Apple's Vision Pro, which gets plain links that serve a whole song.
const VISION: App = App {
    name: "VISIONOS",
    number: "101",
    version: "1.02",
    agent: SAFARI,
    device: &[
        ("deviceMake", "Apple"),
        ("deviceModel", "RealityDevice17,1"),
        ("osName", "visionOS"),
        ("osVersion", "26.5.23O471"),
        ("userAgent", SAFARI),
    ],
    patience: Duration::from_secs(6),
};

/// One file YouTube offers of a video: its sound or its picture. Every field may be missing.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Format {
    pub itag: u32,
    pub url: String,
    pub mime_type: String,
    pub bitrate: u64,
    pub height: Option<u32>,
    pub content_length: Option<String>,
    /// How loud the song is against YouTube's reference level, about -14 LUFS.
    pub loudness_db: Option<f64>,
    /// A copy with its loud and quiet parts evened out.
    pub is_drc: bool,
    pub audio_track: Option<AudioTrack>,
}

/// Only on videos with dubs. The default one is the original.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioTrack {
    pub audio_is_default: Option<bool>,
}

/// What YouTube offers of a video.
pub struct Offer {
    pub formats: Vec<Format>,
    /// The visitor id that asked. YouTube may refuse its links and serve another visitor's.
    pub visitor: String,
}

pub struct Youtube {
    http: Client,
    base: String,
    /// The id YouTube gave this session, until `forget_visitor`.
    visitor: Mutex<Option<String>>,
}

/// A client for every request the server makes. No limit on a whole answer: a song's sound takes as
/// long as the song plays. One that stops coming for half a minute is given up.
pub fn http_client() -> Result<Client> {
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30));
    Ok(client.build()?)
}

/// YouTube won't serve this link, but may serve another to the same file.
pub fn is_refusal(status: StatusCode) -> bool {
    matches!(status, StatusCode::FORBIDDEN | StatusCode::GONE)
}

/// A failed request in words, without its address: a song's link holds this computer's own.
pub fn unreachable(e: reqwest::Error) -> Error {
    let e = e.without_url();
    let mut cause: &dyn std::error::Error = &e;
    while let Some(inner) = cause.source() {
        cause = inner;
    }
    Error::failed(format!("No answer: {cause}"))
}

impl Youtube {
    /// `base` is YOUTUBE, or a stand-in's address in the tests.
    pub fn at(http: Client, base: &str) -> Youtube {
        Youtube { http, base: base.to_owned(), visitor: Mutex::default() }
    }

    async fn ask(&self, app: &App, what: &str, body: Value) -> Result<Value> {
        let visitor = lock(&self.visitor).clone();
        self.ask_as(visitor, app, what, body).await
    }

    async fn ask_as(
        &self,
        visitor: Option<String>,
        app: &App,
        what: &str,
        mut body: Value,
    ) -> Result<Value> {
        let is_new = visitor.is_none();
        let mut client =
            json!({ "hl": "en", "clientName": app.name, "clientVersion": app.version });
        for (key, value) in app.device {
            client[key] = json!(value);
        }
        if let Some(id) = &visitor {
            client["visitorData"] = json!(id);
        }
        body["context"] = json!({ "client": client });
        let mut request = self
            .http
            .post(format!("{}/youtubei/v1/{what}?prettyPrint=false", self.base))
            .timeout(app.patience)
            .header("origin", YOUTUBE)
            .header("user-agent", app.agent)
            .header("x-youtube-client-name", app.number)
            .header("x-youtube-client-version", app.version)
            .json(&body);
        if let Some(id) = visitor {
            request = request.header("x-goog-visitor-id", id);
        }
        let answer = request.send().await.map_err(unreachable)?;
        let status = answer.status().as_u16();
        if matches!(status, 403 | 429) {
            return Err(Error::TurnedAway(format!("YouTube answered {status}")));
        }
        if !answer.status().is_success() {
            return Err(Error::failed(format!("YouTube answered {status}")));
        }
        let page: Value = serde_json::from_slice(&answer.bytes().await.map_err(unreachable)?)?;
        // An answer to a visitor names that same one, which may be forgotten by now.
        if let Some(id) = pages::visitor(&page).filter(|_| is_new) {
            lock(&self.visitor).get_or_insert(id);
        }
        Ok(page)
    }

    /// This session's visitor id, a new one if there is none.
    async fn visitor(&self) -> Result<String> {
        let known = lock(&self.visitor).clone();
        if let Some(id) = known {
            return Ok(id);
        }
        self.ask_as(None, &VISION, "visitor_id", json!({})).await?;
        let new = lock(&self.visitor).clone();
        new.ok_or_else(|| Error::failed("YouTube gave no visitor id"))
    }

    /// Get a new visitor id for the next question, unless that has happened since `id`.
    pub fn forget_visitor(&self, id: &str) {
        lock(&self.visitor).take_if(|now| now == id);
    }

    /// Search YouTube Music. `filter` is the site's own code for "songs only" and the like. Without
    /// one the answer starts with the top result.
    pub async fn search(&self, query: &str, filter: Option<&str>) -> Result<Value> {
        let mut ask = json!({ "query": query });
        if let Some(filter) = filter {
            ask["params"] = json!(filter);
        }
        self.ask(&MUSIC, "search", ask).await
    }

    /// A page of YouTube Music, or the next part of one: `{"browseId": …}` or `{"continuation": …}`.
    pub async fn browse(&self, page: Value) -> Result<Value> {
        self.ask(&MUSIC, "browse", page).await
    }

    /// The same page on YouTube's own site, which says why there is none.
    pub async fn browse_web(&self, page: Value) -> Result<Value> {
        self.ask(&WEB, "browse", page).await
    }

    /// What YouTube Music plays next to a song: `{"videoId": …}`.
    pub async fn next(&self, song: Value) -> Result<Value> {
        self.ask(&MUSIC, "next", song).await
    }

    /// The files YouTube offers of a video, each with a link that plays.
    pub async fn formats(&self, id: &VideoId) -> Result<Offer> {
        // YouTube answers no player request without a visitor id.
        let visitor = self.visitor().await?;
        let ask = json!({ "videoId": id.as_str(), "contentCheckOk": true, "racyCheckOk": true });
        let mut answer = self.ask_as(Some(visitor.clone()), &VISION, "player", ask).await?;
        let status = &answer["playabilityStatus"];
        if status["status"] != "OK" {
            let reason = status["reason"].as_str().unwrap_or("no reason given");
            return Err(Error::failed(format!("YouTube: {reason}")));
        }
        let formats = answer["streamingData"]["adaptiveFormats"].take();
        let formats = formats.as_array().map_or(&[][..], Vec::as_slice);
        let formats = formats.iter().filter_map(|f| Format::deserialize(f).ok()).collect();
        Ok(Offer { formats, visitor })
    }

    /// Whether YouTube refuses the end of a file. It serves some visitors only the first 1 MB of
    /// many songs, and refuses a request that reaches past that. No answer counts as no.
    pub async fn refuses_end(&self, format: &Format) -> bool {
        let size = format.content_length.as_ref().and_then(|size| size.parse::<u64>().ok());
        let Some(last) = size.and_then(|size| size.checked_sub(1)) else {
            return false;
        };
        let ask = self.http.get(&format.url).header("range", format!("bytes={last}-{last}"));
        let Ok(answer) = ask.timeout(Duration::from_secs(3)).send().await else {
            return false;
        };
        let refused = is_refusal(answer.status());
        // Read, so that the song itself can use the same connection.
        let _ = answer.bytes().await;
        refused
    }

    /// Ask for a file at a link YouTube gave, from `range` on.
    pub async fn file(&self, url: &str, range: &str) -> Result<reqwest::Response> {
        self.http.get(url).header("range", range).send().await.map_err(unreachable)
    }
}
