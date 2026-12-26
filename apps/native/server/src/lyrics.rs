//! Lyrics from LRCLIB (https://lrclib.net), kept in the `lyrics` table. A found answer is kept for
//! good, so a downloaded song's lyrics work offline. A miss is asked again at most once a day:
//! LRCLIB may fetch a missing song later.

use std::sync::Arc;
use std::time::Duration;

use reqwest::Client;
use rusqlite::params;
use serde_json::Value;

use crate::catalog::Catalog;
use crate::db::{now_ms, Db};
use crate::error::{Error, Result};
use crate::jobs::Jobs;
use crate::library::{first, track};
use crate::lrc::{lyrics_from, lyrics_query, Lyrics, Query, Record};
use crate::types::TrackId;
use crate::youtube::unreachable;

pub const LRCLIB: &str = "https://lrclib.net/api";
/// LRCLIB asks every client to name itself.
const USER_AGENT: &str = "Looptone v0.1 (self-hosted music player)";
/// A search match whose length is further off than this has its timings dropped: they would drift.
const SYNC_TOLERANCE_S: f64 = 3.0;
const RECHECK_MS: i64 = 24 * 60 * 60 * 1000;

/// Why a song's lyrics are not known now. Nothing is written down, so the next look asks again.
enum Unknown {
    /// LRCLIB answered, but with neither lyrics nor "not found": a hiccup on its side.
    Hiccup(String),
    /// LRCLIB or YouTube can't be reached.
    Offline(Error),
}

impl From<Error> for Unknown {
    fn from(e: Error) -> Unknown {
        Unknown::Offline(e)
    }
}

pub struct LyricsStore {
    db: Arc<Db>,
    catalog: Arc<Catalog>,
    http: Client,
    base: String,
    asking: Jobs<TrackId, Lyrics>,
}

fn has_words(text: &Option<String>) -> bool {
    text.as_ref().is_some_and(|text| !text.is_empty())
}

fn record_in(body: &Value) -> Record {
    let text = |name: &str| body[name].as_str().map(str::to_owned);
    Record {
        instrumental: body["instrumental"] == true,
        plain_lyrics: text("plainLyrics"),
        synced_lyrics: text("syncedLyrics"),
    }
}

/// The closest in length of these matches that has words: one with timings that fit, if there is one.
fn closest(found: &[Value], seconds: Option<i64>) -> Option<Record> {
    let mut matches: Vec<(f64, Record)> = Vec::new();
    for body in found {
        let off = match (body["duration"].as_f64(), seconds) {
            (Some(length), Some(seconds)) => (length - seconds as f64).abs(),
            _ => f64::INFINITY,
        };
        let mut record = record_in(body);
        if off > SYNC_TOLERANCE_S {
            record.synced_lyrics = None;
        }
        matches.push((off, record));
    }
    matches.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut records = matches.into_iter().map(|(_, record)| record);
    let timed = records.clone().find(|r| has_words(&r.synced_lyrics));
    timed.or_else(|| records.find(|r| has_words(&r.plain_lyrics) || r.instrumental))
}

impl LyricsStore {
    /// `base` is LRCLIB's address, or a stand-in's in the tests.
    pub fn new(db: Arc<Db>, catalog: Arc<Catalog>, http: Client, base: &str) -> Arc<LyricsStore> {
        Arc::new(LyricsStore { db, catalog, http, base: base.to_owned(), asking: Jobs::default() })
    }

    /// A song's lyrics: from the library, else from LRCLIB.
    pub async fn get(self: &Arc<Self>, id: &TrackId) -> Result<Lyrics> {
        let sql = "SELECT record, checked_at FROM lyrics WHERE track_id = ?1";
        let row = self.db.read(|c| {
            first(c, sql, [id], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?)))
        })?;
        let missed_before = match row {
            Some((Some(record), _)) => return Ok(lyrics_from(&serde_json::from_str(&record)?)),
            Some((None, at)) if now_ms() - at < RECHECK_MS => return Ok(Lyrics::None),
            row => row.is_some(),
        };
        let (me, song) = (self.clone(), id.clone());
        let look = async move {
            Ok(match me.look_up(&song).await {
                Ok(lyrics) => lyrics,
                Err(Unknown::Hiccup(why)) => {
                    eprintln!("lyrics {song}: {why}");
                    Lyrics::None
                }
                // A miss from earlier still holds. Without one, say why there are none.
                Err(Unknown::Offline(e)) => {
                    eprintln!("lyrics {song}: {}", e.message());
                    if missed_before {
                        Lyrics::None
                    } else {
                        Lyrics::Offline
                    }
                }
            })
        };
        self.asking.run(id.clone(), look).await
    }

    async fn look_up(&self, id: &TrackId) -> Result<Lyrics, Unknown> {
        let mut song = self.db.read(|c| track(c, id))?;
        if let (None, Some(video)) = (&song, id.video()) {
            song = self.catalog.song(&video).await?;
        }
        let Some(song) = song else {
            return Ok(Lyrics::None);
        };
        let query = lyrics_query(&song);
        let mut record = self.exact(&query, query.album.as_deref()).await?;
        // YouTube's album name may not be LRCLIB's: without it the title, artist and length decide.
        if record.is_none() && query.album.is_some() {
            record = self.exact(&query, None).await?;
        }
        if record.is_none() {
            record = self.search(&query).await?;
        }
        let json = record.as_ref().map(serde_json::to_string).transpose().map_err(Error::from)?;
        self.db.write(|c| {
            c.prepare_cached(
                "INSERT INTO lyrics (track_id, record, checked_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT (track_id) DO UPDATE SET record = excluded.record, checked_at = excluded.checked_at",
            )?
            .execute(params![id, json, now_ms()])?;
            Ok(())
        })?;
        Ok(record.as_ref().map_or(Lyrics::None, lyrics_from))
    }

    /// LRCLIB's answer, or None when it has none.
    async fn ask(&self, what: &str, query: &[(&str, &str)]) -> Result<Option<Value>, Unknown> {
        let url = format!("{}/{what}", self.base);
        let request = self.http.get(url).query(query).header("user-agent", USER_AGENT);
        let answer = request.timeout(Duration::from_secs(30)).send().await.map_err(unreachable)?;
        match answer.status().as_u16() {
            404 => Ok(None),
            200 => {
                let bytes = answer.bytes().await.map_err(unreachable)?;
                serde_json::from_slice(&bytes)
                    .map_err(|e| Unknown::Hiccup(format!("LRCLIB's answer: {e}")))
            }
            status => Err(Unknown::Hiccup(format!("LRCLIB answered {status}"))),
        }
    }

    /// The song with this title, artist and album, and a length within 2 s.
    async fn exact(&self, query: &Query, album: Option<&str>) -> Result<Option<Record>, Unknown> {
        let seconds = query.seconds.map(|s| s.to_string());
        let mut ask = vec![("track_name", query.title.as_str()), ("artist_name", &query.artist)];
        ask.extend(album.map(|album| ("album_name", album)));
        ask.extend(seconds.as_deref().map(|seconds| ("duration", seconds)));
        Ok(self.ask("get", &ask).await?.map(|body| record_in(&body)))
    }

    /// A music video often runs longer than the song: look by title and artist alone.
    async fn search(&self, query: &Query) -> Result<Option<Record>, Unknown> {
        if query.title.is_empty() || query.artist.is_empty() {
            return Ok(None);
        }
        let found = self
            .ask("search", &[("track_name", &query.title), ("artist_name", &query.artist)])
            .await?;
        Ok(found.as_ref().and_then(Value::as_array).and_then(|found| closest(found, query.seconds)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::lock;
    use crate::library::save_track;
    use crate::testing::{fake_youtube, fake_yt_dlp, id, serve, song};
    use crate::types::Named;
    use crate::youtube::http_client;
    use axum::extract::{Path, Query as Asked, State};
    use axum::http::StatusCode;
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::json;
    use std::collections::HashMap;
    use std::sync::Mutex;

    /// What a stand-in for LRCLIB answers in turn, and what it was asked.
    #[derive(Default)]
    struct Lrclib {
        answers: Vec<(u16, Value)>,
        asked: Vec<String>,
    }

    async fn answer(
        State(lrclib): State<Arc<Mutex<Lrclib>>>,
        Path(what): Path<String>,
        Asked(query): Asked<HashMap<String, String>>,
    ) -> Response {
        let mut lrclib = lock(&lrclib);
        let mut query: Vec<_> = query.into_iter().map(|(k, v)| format!("{k}={v}")).collect();
        query.sort();
        lrclib.asked.push(format!("{what}?{}", query.join("&")));
        let (status, body) = lrclib.answers.remove(0);
        (StatusCode::from_u16(status).unwrap(), Json(body)).into_response()
    }

    async fn setup(answers: Vec<(u16, Value)>) -> (Arc<LyricsStore>, Arc<Mutex<Lrclib>>, Arc<Db>) {
        let lrclib = Arc::new(Mutex::new(Lrclib { answers, asked: vec![] }));
        let base =
            serve(Router::new().route("/{what}", get(answer)).with_state(lrclib.clone())).await;
        let db = Arc::new(Db::in_memory());
        let mut track = song(1, "Mock Artist");
        track.album = Some(Named { id: "MPRE1".into(), name: "Mock Album".into() });
        db.write(|c| save_track(c, &track)).unwrap();
        let catalog = Arc::new(Catalog::new(fake_youtube().await.client(), fake_yt_dlp().0));
        (LyricsStore::new(db.clone(), catalog, http_client().unwrap(), &base), lrclib, db)
    }

    fn plain(line: &str) -> Lyrics {
        Lyrics::Plain { lines: vec![line.into()] }
    }

    #[tokio::test]
    async fn found_lyrics_are_asked_for_once() {
        let (lyrics, lrclib, _) =
            setup(vec![(200, json!({ "plainLyrics": "a line", "syncedLyrics": null }))]).await;
        assert_eq!(lyrics.get(&id(1)).await.unwrap(), plain("a line"));
        assert_eq!(lyrics.get(&id(1)).await.unwrap(), plain("a line"));
        let want =
            "get?album_name=Mock Album&artist_name=Mock Artist&duration=200&track_name=Mock Song 1";
        assert_eq!(lock(&lrclib).asked, [want]);
    }

    #[tokio::test]
    async fn without_an_exact_match_the_closest_one_with_words_is_taken() {
        let found = json!([
            { "duration": 500, "plainLyrics": "far off", "syncedLyrics": "[00:01.00]far off" },
            { "duration": 200, "plainLyrics": null, "syncedLyrics": null },
            { "duration": 201, "plainLyrics": "close", "syncedLyrics": "" },
            { "duration": 203, "plainLyrics": "timed", "syncedLyrics": "[00:01.00]timed" },
        ]);
        let (lyrics, lrclib, _) =
            setup(vec![(404, json!({})), (404, json!({})), (200, found)]).await;
        let Lyrics::Synced { lines } = lyrics.get(&id(1)).await.unwrap() else {
            panic!("not timed")
        };
        assert_eq!((lines[0].ms, lines[0].text.as_str()), (1000, "timed"));
        let asked = &lock(&lrclib).asked;
        assert!(asked[1].starts_with("get?artist_name=Mock Artist&duration"), "{asked:?}");
        assert_eq!(asked[2], "search?artist_name=Mock Artist&track_name=Mock Song 1");
    }

    #[test]
    fn a_match_too_far_off_in_length_keeps_only_its_plain_text() {
        let far =
            json!({ "duration": 260, "plainLyrics": "words", "syncedLyrics": "[00:01.00]words" });
        let record = closest(&[json!({ "duration": 200 }), far], Some(200)).unwrap();
        assert_eq!((record.plain_lyrics.as_deref(), record.synced_lyrics), (Some("words"), None));
        assert_eq!(closest(&[json!({ "duration": 200 })], Some(200)), None);
        assert!(closest(&[json!({ "instrumental": true })], None).unwrap().instrumental);
    }

    #[tokio::test]
    async fn a_miss_is_asked_again_a_day_later() {
        let none = || vec![(404, json!({})), (404, json!({})), (200, json!([]))];
        let (lyrics, lrclib, db) = setup([none(), none()].concat()).await;
        assert_eq!(lyrics.get(&id(1)).await.unwrap(), Lyrics::None);
        assert_eq!(lyrics.get(&id(1)).await.unwrap(), Lyrics::None);
        assert_eq!(lock(&lrclib).asked.len(), 3);
        db.write(|c| Ok(c.execute("UPDATE lyrics SET checked_at = checked_at - 86400001", [])?))
            .unwrap();
        assert_eq!(lyrics.get(&id(1)).await.unwrap(), Lyrics::None);
        assert_eq!(lock(&lrclib).asked.len(), 6);
    }

    #[tokio::test]
    async fn a_hiccup_is_not_written_down_and_no_connection_says_so() {
        let found = json!({ "plainLyrics": "a line" });
        let (lyrics, _, db) = setup(vec![(500, json!({})), (200, found)]).await;
        assert_eq!(lyrics.get(&id(1)).await.unwrap(), Lyrics::None);
        assert_eq!(lyrics.get(&id(1)).await.unwrap(), plain("a line"));
        // A song the library doesn't hold, and a YouTube that doesn't answer for it.
        assert_eq!(lyrics.get(&id(2)).await.unwrap(), Lyrics::Offline);
        // A miss from before still holds.
        db.write(|c| Ok(c.execute("INSERT INTO lyrics VALUES (?1, NULL, 0)", [id(2)])?)).unwrap();
        assert_eq!(lyrics.get(&id(2)).await.unwrap(), Lyrics::None);
        let gone = TrackId::local("0123456789abcdef");
        assert_eq!(lyrics.get(&gone).await.unwrap(), Lyrics::None);
    }
}
