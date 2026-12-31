//! The library's part of the API: likes, playlists, plays, downloads and local files. This is the
//! boundary: every path parameter and body is checked here, and what is below trusts its types.

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, X_CONTENT_TYPE_OPTIONS};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use serde_json::Value;

use crate::app::{json_in, track_id, Answer, AppState, Shared};
use crate::db::now_ms;
use crate::error::{Error, Result};
use crate::library;
use crate::link::parse_list_id;
use crate::local::{parse_folders, picture_type, LocalLibrary};
use crate::song_order::{move_song, SongList};
use crate::types::{
    is_id_byte, parse_count, parse_play_report, parse_track, Download, HistoryPage,
    ImportSourceTrack, LastPlay, Playlist, PlaylistSummary, SavedTrack, Track,
};

const MAX_NAME: usize = 200;
const MAX_TRACKS: usize = 1000;
/// YouTube's own limit for one playlist.
const MAX_IMPORT: usize = 5000;
const MAX_PAGE: usize = 200;

pub fn routes() -> Router<Shared> {
    Router::new()
        .route("/likes", get(likes))
        .route("/likes/{id}", put(like).delete(unlike))
        .route("/lists/{list}/{id}", patch(move_in_list))
        .route("/dislikes/{id}", put(dislike).delete(undislike))
        .route("/playlists", get(playlists).post(create_playlist))
        .route("/playlists/{id}", get(playlist).patch(rename_playlist).delete(delete_playlist))
        .route("/playlists/{id}/tracks", post(add_tracks))
        .route("/playlists/{id}/sync", post(sync_playlist))
        .route("/playlists/{id}/tracks/{position}", delete(remove_track).patch(move_track))
        .route("/import", post(import))
        .route("/plays/last", get(last_play))
        .route("/plays/{id}", put(record_play))
        .route("/history", get(history))
        .route("/recent", get(recent))
        .route("/downloads", get(downloads).post(request_downloads))
        .route("/downloads/{id}", delete(remove_download))
        .route("/files/{id}/reveal", post(reveal))
        .route("/local", get(local))
        .route("/local/folders", put(set_folders))
        .route("/local/scan", post(scan))
        .route("/local/{id}/cover", get(cover))
}

fn parse_name(value: &Value) -> Option<&str> {
    let name = value.as_str()?.trim();
    // Counted as the page counts: in UTF-16.
    (!name.is_empty() && name.encode_utf16().count() <= MAX_NAME).then_some(name)
}

fn parse_tracks(value: &Value, max: usize) -> Result<Vec<Track>> {
    let list = value.as_array().filter(|list| list.len() <= max);
    let tracks = list.and_then(|list| list.iter().map(parse_track).collect());
    tracks.ok_or_else(|| Error::bad("songs"))
}

/// A whole number in a path or a query.
fn parse_index(text: &str) -> Option<usize> {
    let digits = (1..=15).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit());
    digits.then(|| text.parse().ok()).flatten()
}

/// The number under `key`. None when there is none; anything else there is refused.
fn count_in(body: &Value, key: &str) -> Result<Option<i64>> {
    body.get(key).map(|value| parse_count(value).ok_or_else(|| Error::bad(key))).transpose()
}

/// The song in a body, which must be the one the address names.
fn named_track(id: &str, body: &Value) -> Result<Track> {
    parse_track(&body["track"])
        .filter(|track| track.id.as_str() == id)
        .ok_or_else(|| Error::bad("song"))
}

fn playlist_id(id: &str) -> Result<&str> {
    let fits = (1..=64).contains(&id.len()) && id.bytes().all(is_id_byte);
    fits.then_some(id).ok_or_else(|| Error::bad("playlist id"))
}

type Params = Query<HashMap<String, String>>;

/// The size of the page asked for in `limit`, 1 to MAX_PAGE.
fn limit_in(query: &HashMap<String, String>, default: usize) -> Result<usize> {
    let limit = query.get("limit").map_or(Some(default), |limit| parse_index(limit));
    limit.filter(|limit| (1..=MAX_PAGE).contains(limit)).ok_or_else(|| Error::bad("limit"))
}

async fn likes(State(app): AppState) -> Answer<Vec<SavedTrack>> {
    app.db.read(library::likes).map(Json)
}

async fn like(State(app): AppState, Path(id): Path<String>, body: Bytes) -> Answer<SavedTrack> {
    let body = json_in(&body);
    let track = named_track(&id, &body)?;
    let liked_at = count_in(&body, "likedAt")?;
    app.db.write(|c| library::like(c, &track, liked_at)).map(Json)
}

async fn unlike(State(app): AppState, Path(id): Path<String>) -> Result<StatusCode> {
    let id = track_id(&id)?;
    app.db.write(|c| library::unlike(c, &id)).map(|()| StatusCode::NO_CONTENT)
}

/// Move a song in Liked songs, Downloaded or Local files.
async fn move_in_list(
    State(app): AppState,
    Path((list, id)): Path<(String, String)>,
    body: Bytes,
) -> Result<StatusCode> {
    let list = SongList::parse(&list).ok_or_else(|| Error::bad("list"))?;
    let id = track_id(&id)?;
    let above = match json_in(&body).get("above") {
        Some(Value::Null) => None,
        Some(Value::String(above)) => Some(track_id(above).map_err(|_| Error::bad("above"))?),
        _ => return Err(Error::bad("above")),
    };
    app.db.write(|c| move_song(c, list, &id, above.as_ref())).map(|()| StatusCode::NO_CONTENT)
}

/// "Not for me" on a suggestion. DELETE takes it back.
async fn dislike(State(app): AppState, Path(id): Path<String>, body: Bytes) -> Result<StatusCode> {
    let track = named_track(&id, &json_in(&body))?;
    app.db.write(|c| library::dislike(c, &track, now_ms())).map(|()| StatusCode::NO_CONTENT)
}

async fn undislike(State(app): AppState, Path(id): Path<String>) -> Result<StatusCode> {
    let id = track_id(&id)?;
    app.db.write(|c| library::undislike(c, &id)).map(|()| StatusCode::NO_CONTENT)
}

async fn playlists(State(app): AppState) -> Answer<Vec<PlaylistSummary>> {
    app.db.read(library::playlists).map(Json)
}

async fn create_playlist(
    State(app): AppState,
    body: Bytes,
) -> Result<(StatusCode, Json<Playlist>)> {
    let body = json_in(&body);
    if !body.is_object() && !body.is_null() {
        return Err(Error::bad("playlist"));
    }
    let name = match body.get("name").filter(|name| *name != "") {
        Some(name) => Some(parse_name(name).ok_or_else(|| Error::bad("name"))?),
        None => None,
    };
    let tracks =
        body.get("tracks").map_or(Ok(Vec::new()), |tracks| parse_tracks(tracks, MAX_TRACKS))?;
    let made = app.db.write(|c| library::create_playlist(c, name, &tracks, None, now_ms()))?;
    Ok((StatusCode::CREATED, Json(made)))
}

/// Save an import preview's songs as a new playlist. GET /api/import/preview makes the preview.
async fn import(State(app): AppState, body: Bytes) -> Result<(StatusCode, Json<Playlist>)> {
    let body = json_in(&body);
    let list = body["youtubePlaylistId"].as_str().and_then(parse_list_id);
    let list = list.ok_or_else(|| Error::bad("playlist id"))?;
    let name = parse_name(&body["name"]).ok_or_else(|| Error::bad("name"))?;
    let tracks = parse_tracks(&body["tracks"], MAX_IMPORT)?;
    let sources = parse_import_sources(&body["sourceTracks"], MAX_IMPORT)?;
    if tracks.is_empty() || sources.is_empty() {
        return Err(Error::bad("songs"));
    }
    let made =
        app.db.write(|c| library::import_playlist(c, name, &tracks, &sources, list, now_ms()))?;
    Ok((StatusCode::CREATED, Json(made)))
}

fn parse_import_sources(value: &Value, max: usize) -> Result<Vec<ImportSourceTrack>> {
    let list = value.as_array().filter(|list| list.len() <= max);
    let sources = list.and_then(|list| {
        list.iter()
            .map(|v| {
                Some(ImportSourceTrack {
                    source_video_id: {
                        let id = v.get("sourceVideoId")?.as_str()?;
                        if id.len() != 11 || !id.bytes().all(is_id_byte) {
                            return None;
                        }
                        id.to_owned()
                    },
                    track: parse_track(v.get("track")?)?,
                    position: parse_count(v.get("position")?)? as usize,
                })
            })
            .collect()
    });
    sources.ok_or_else(|| Error::bad("source tracks"))
}

async fn sync_playlist(
    State(app): AppState,
    Path(id): Path<String>,
    body: Bytes,
) -> Answer<Playlist> {
    let (id, body) = (playlist_id(&id)?, json_in(&body));
    let youtube_id = body["youtubePlaylistId"]
        .as_str()
        .and_then(parse_list_id)
        .ok_or_else(|| Error::bad("playlist id"))?;
    let name = parse_name(&body["name"]).ok_or_else(|| Error::bad("name"))?;
    let tracks = parse_tracks(&body["tracks"], MAX_IMPORT)?;
    let sources = parse_import_sources(&body["sourceTracks"], MAX_IMPORT)?;
    if sources.is_empty() || tracks.is_empty() {
        return Err(Error::bad("empty sync"));
    }
    app.db
        .write(|c| {
            library::sync_imported_playlist(c, id, youtube_id, name, &tracks, &sources, now_ms())
        })
        .map(Json)
}

async fn playlist(State(app): AppState, Path(id): Path<String>) -> Answer<Playlist> {
    app.db.read(|c| library::playlist(c, &id)).map(Json)
}

async fn rename_playlist(
    State(app): AppState,
    Path(id): Path<String>,
    body: Bytes,
) -> Answer<Playlist> {
    let (id, body) = (playlist_id(&id)?, json_in(&body));
    let name = parse_name(&body["name"]).ok_or_else(|| Error::bad("name"))?;
    app.db.write(|c| library::rename_playlist(c, id, name, now_ms())).map(Json)
}

async fn delete_playlist(State(app): AppState, Path(id): Path<String>) -> Result<StatusCode> {
    let id = playlist_id(&id)?;
    app.db.write(|c| library::delete_playlist(c, id)).map(|()| StatusCode::NO_CONTENT)
}

async fn add_tracks(State(app): AppState, Path(id): Path<String>, body: Bytes) -> Answer<Playlist> {
    let (id, body) = (playlist_id(&id)?, json_in(&body));
    let tracks = parse_tracks(&body["tracks"], MAX_TRACKS)?;
    let position = count_in(&body, "position")?.map(|position| position as usize);
    let added_at = count_in(&body, "addedAt")?;
    app.db.write(|c| library::add_tracks(c, id, &tracks, position, added_at, now_ms())).map(Json)
}

async fn remove_track(
    State(app): AppState,
    Path((id, position)): Path<(String, String)>,
    Query(query): Params,
) -> Answer<Playlist> {
    let id = playlist_id(&id)?;
    let position = parse_index(&position).ok_or_else(|| Error::bad("position"))?;
    let track = track_id(query.get("trackId").map_or("", String::as_str))?;
    app.db.write(|c| library::remove_track(c, id, position, &track, now_ms())).map(Json)
}

async fn move_track(
    State(app): AppState,
    Path((id, from)): Path<(String, String)>,
    body: Bytes,
) -> Answer<Playlist> {
    let (id, body) = (playlist_id(&id)?, json_in(&body));
    let (from, to) = (parse_index(&from), parse_count(&body["to"]).map(|to| to as usize));
    let (Some(from), Some(to)) = (from, to) else {
        return Err(Error::bad("position"));
    };
    let track = track_id(body["trackId"].as_str().unwrap_or_default())?;
    app.db.write(|c| library::move_track(c, id, from, to, &track, now_ms())).map(Json)
}

async fn record_play(
    State(app): AppState,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<StatusCode> {
    if !(8..=64).contains(&id.len()) || !id.bytes().all(is_id_byte) {
        return Err(Error::bad("play id"));
    }
    let report = parse_play_report(&json_in(&body)).ok_or_else(|| Error::bad("play"))?;
    app.db.write(|c| library::record_play(c, &id, &report)).map(|()| StatusCode::NO_CONTENT)
}

async fn last_play(State(app): AppState) -> Answer<Option<LastPlay>> {
    app.db.read(library::last_play).map(Json)
}

async fn history(State(app): AppState, Query(query): Params) -> Answer<HistoryPage> {
    let limit = limit_in(&query, 50)?;
    let before =
        query.get("before").map(|before| parse_index(before).ok_or_else(|| Error::bad("before")));
    let before = before.transpose()?.map_or(i64::MAX, |before| before as i64);
    app.db.read(|c| library::history(c, limit, before)).map(Json)
}

/// Different songs, the most recently played first.
async fn recent(State(app): AppState, Query(query): Params) -> Answer<Vec<Track>> {
    let limit = limit_in(&query, 20)?;
    app.db.read(|c| library::recent(c, limit)).map(Json)
}

async fn downloads(State(app): AppState) -> Answer<Vec<Download>> {
    app.downloads.list().map(Json)
}

/// Queue songs to download. Answers with the whole list, so the screen shows them queued at once.
async fn request_downloads(
    State(app): AppState,
    body: Bytes,
) -> Result<(StatusCode, Json<Vec<Download>>)> {
    let body = json_in(&body);
    let tracks = parse_tracks(&body["tracks"], MAX_IMPORT)?;
    if tracks.is_empty() {
        return Err(Error::bad("songs"));
    }
    if tracks.iter().any(|track| track.id.is_local()) {
        let here = "Local files are on this computer already";
        return Err(Error::Refused(StatusCode::BAD_REQUEST, here.into()));
    }
    app.downloads.request(&tracks, body["undo"] == true)?;
    Ok((StatusCode::ACCEPTED, Json(app.downloads.list()?)))
}

async fn remove_download(State(app): AppState, Path(id): Path<String>) -> Result<StatusCode> {
    app.downloads.remove(&track_id(&id)?).map(|()| StatusCode::NO_CONTENT)
}

/// Open the file manager at a song's file: a download, or a song from the music folders.
async fn reveal(
    State(app): AppState,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    // A JSON body makes a page from another site ask the server first, which it never allows: so no
    // website can open windows on this computer.
    let kind = headers.get(CONTENT_TYPE).and_then(|kind| kind.to_str().ok()).unwrap_or_default();
    if !kind.starts_with("application/json") {
        return Err(Error::Refused(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Send a JSON body".into()));
    }
    let file = app.file_of(&track_id(&id)?)?.filter(|file| file.is_file());
    (app.reveal)(&file.ok_or_else(|| Error::missing("This song's file is gone"))?);
    Ok(StatusCode::NO_CONTENT)
}

async fn local(State(app): AppState) -> Answer<LocalLibrary> {
    app.local.state().map(Json)
}

/// Save the music folders. The scan runs on; GET /api/local shows how it goes.
async fn set_folders(
    State(app): AppState,
    body: Bytes,
) -> Result<(StatusCode, Json<LocalLibrary>)> {
    app.local.set_folders(&parse_folders(&json_in(&body)["folders"])?)?;
    Ok((StatusCode::ACCEPTED, Json(app.local.state()?)))
}

async fn scan(State(app): AppState) -> Result<(StatusCode, Json<LocalLibrary>)> {
    app.local.scan();
    Ok((StatusCode::ACCEPTED, Json(app.local.state()?)))
}

async fn cover(State(app): AppState, Path(id): Path<String>) -> Result<Response> {
    let id = track_id(&id).ok().filter(|id| id.is_local()).ok_or_else(|| Error::bad("track id"))?;
    let picture =
        app.local.cover(&id).await?.ok_or_else(|| Error::missing("This song has no cover"))?;
    let headers = [
        (CONTENT_TYPE, picture_type(&picture)),
        (X_CONTENT_TYPE_OPTIONS, "nosniff"),
        // The address changes with the file, so a cover never changes under one address.
        (CACHE_CONTROL, "private, max-age=31536000, immutable"),
    ];
    Ok((headers, picture).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{app, id, mp3, song, until, wav, Setup, PNG};
    use axum::http::Method;
    use serde_json::json;

    fn sent(track: &Track) -> Value {
        json!({ "track": track })
    }

    /// The titles of a list of songs in the answer.
    fn titles(list: &Value) -> Vec<&str> {
        list.as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["track"]["title"].as_str().unwrap())
            .collect()
    }

    async fn made(s: &Setup, tracks: &[Track]) -> String {
        let made =
            s.ok(Method::POST, "/api/playlists", json!({ "name": "Mix", "tracks": tracks })).await;
        made["id"].as_str().unwrap().to_owned()
    }

    #[tokio::test]
    async fn songs_are_liked_listed_and_unliked() {
        let s = app().await;
        let path = format!("/api/likes/{}", id(1));
        let liked =
            s.ok(Method::PUT, &path, json!({ "track": song(1, "A"), "likedAt": 1234 })).await;
        assert_eq!(liked, json!({ "track": song(1, "A"), "addedAt": 1234 }));
        assert_eq!(s.get("/api/likes").await, json!([liked]));
        for bad in [
            sent(&song(2, "A")),
            json!({ "track": { "id": id(1) } }),
            json!({ "track": song(1, "A"), "likedAt": -1 }),
            json!([]),
        ] {
            assert_eq!(s.status(Method::PUT, &path, bad).await, 400);
        }
        assert_eq!(s.status(Method::DELETE, &path, Value::Null).await, 204);
        assert_eq!(s.get("/api/likes").await, json!([]));
        assert_eq!(s.status(Method::DELETE, "/api/likes/bad", Value::Null).await, 400);
        let path = format!("/api/dislikes/{}", id(1));
        assert_eq!(s.status(Method::PUT, &path, sent(&song(1, "A"))).await, 204);
        assert_eq!(s.status(Method::DELETE, &path, Value::Null).await, 204);
    }

    #[tokio::test]
    async fn a_song_moves_in_a_list_above_another_or_to_the_end() {
        let s = app().await;
        for n in 1..=3 {
            let like = json!({ "track": song(n, "A"), "likedAt": n });
            s.ok(Method::PUT, &format!("/api/likes/{}", id(n)), like).await;
        }
        let path = format!("/api/lists/liked/{}", id(1));
        assert_eq!(s.status(Method::PATCH, &path, json!({ "above": id(3) })).await, 204);
        assert_eq!(
            titles(&s.get("/api/likes").await),
            ["Mock Song 1", "Mock Song 3", "Mock Song 2"]
        );
        assert_eq!(s.status(Method::PATCH, &path, json!({ "above": null })).await, 204);
        assert_eq!(
            titles(&s.get("/api/likes").await),
            ["Mock Song 3", "Mock Song 2", "Mock Song 1"]
        );
        let last = || json!({ "above": null });
        for (path, body, status) in [
            (path.clone(), json!({}), 400),
            (path.clone(), json!({ "above": 3 }), 400),
            (path.clone(), json!({ "above": "bad" }), 400),
            ("/api/lists/liked/bad".into(), last(), 400),
            (format!("/api/lists/mixes/{}", id(1)), last(), 400),
            (path.clone(), json!({ "above": id(9) }), 409),
            (format!("/api/lists/local/{}", id(1)), last(), 404),
        ] {
            assert_eq!(s.status(Method::PATCH, &path, body.clone()).await, status, "{path} {body}");
        }
    }

    #[tokio::test]
    async fn playlists_are_made_renamed_filled_reordered_and_deleted() {
        let s = app().await;
        let first = s.ok(Method::POST, "/api/playlists", Value::Null).await;
        assert_eq!(first["name"], "My playlist #1");
        let path = format!("/api/playlists/{}", made(&s, &[song(1, "A"), song(2, "A")]).await);
        assert_eq!(
            s.ok(Method::PATCH, &path, json!({ "name": "  Road trip " })).await["name"],
            "Road trip"
        );
        let tracks = format!("{path}/tracks");
        let add = json!({ "tracks": [song(3, "A")], "position": 0, "addedAt": 7 });
        let filled = s.ok(Method::POST, &tracks, add).await;
        assert_eq!(titles(&filled["tracks"]), ["Mock Song 3", "Mock Song 1", "Mock Song 2"]);
        assert_eq!(filled["tracks"][0]["addedAt"], 7);
        let moved =
            s.ok(Method::PATCH, &format!("{tracks}/0"), json!({ "to": 2, "trackId": id(3) })).await;
        assert_eq!(moved["trackIds"], json!([id(1), id(2), id(3)]));
        // The page's idea of the playlist is out of date.
        let stale = json!({ "to": 1, "trackId": id(3) });
        assert_eq!(s.status(Method::PATCH, &format!("{tracks}/0"), stale).await, 409);
        let removed =
            s.ok(Method::DELETE, &format!("{tracks}/1?trackId={}", id(2)), Value::Null).await;
        assert_eq!(removed["trackIds"], json!([id(1), id(3)]));
        assert_eq!(s.get(&path).await, removed);
        assert_eq!(s.status(Method::DELETE, &path, Value::Null).await, 204);
        assert_eq!(s.status(Method::GET, &path, Value::Null).await, 404);
        assert_eq!(s.status(Method::POST, &tracks, json!({ "tracks": [song(4, "A")] })).await, 404);
        assert_eq!(s.get("/api/playlists").await.as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_playlist_that_makes_no_sense_is_refused() {
        let s = app().await;
        let path = format!("/api/playlists/{}", made(&s, &[song(1, "A")]).await);
        let tracks = format!("{path}/tracks");
        let long = "x".repeat(201);
        for (method, path, body) in [
            (Method::POST, "/api/playlists", json!({ "name": 7 })),
            (Method::POST, "/api/playlists", json!({ "name": long })),
            (Method::POST, "/api/playlists", json!({ "tracks": [{ "id": "bad" }] })),
            (Method::POST, "/api/playlists", json!({ "tracks": vec![song(1, "A"); 1001] })),
            (Method::POST, "/api/playlists", json!([])),
            (Method::PATCH, &path, json!({ "name": " " })),
            (Method::PATCH, "/api/playlists/a%2Fb", json!({ "name": "x" })),
            (Method::POST, &tracks, json!({ "tracks": [song(2, "A")], "position": 1.5 })),
            (Method::PATCH, &format!("{tracks}/x"), json!({ "to": 0, "trackId": id(1) })),
            (Method::PATCH, &format!("{tracks}/0"), json!({ "to": 0 })),
            (Method::DELETE, &format!("{tracks}/0"), Value::Null),
        ] {
            assert_eq!(
                s.status(method.clone(), path, body.clone()).await,
                400,
                "{method} {path} {body}"
            );
        }
    }

    #[tokio::test]
    async fn an_import_becomes_a_playlist_that_says_where_it_came_from() {
        let s = app().await;
        let import = |list: &str, tracks: &[Track]| {
            let source_tracks: Vec<_> = tracks
                .iter()
                .enumerate()
                .map(|(position, track)| {
                    json!({
                        "sourceVideoId": track.id.as_str(),
                        "track": track,
                        "position": position,
                    })
                })
                .collect();
            json!({
                "youtubePlaylistId": list,
                "name": "Mock List",
                "tracks": tracks,
                "sourceTracks": source_tracks,
            })
        };
        // More than axum reads without being told to: 5,000 songs are about 2 MB.
        let songs: Vec<_> =
            (0..5000).map(|n| song(n, &format!("Mock Artist {}", "x".repeat(150)))).collect();
        let made = s.ok(Method::POST, "/api/import", import("PLmock123", &songs)).await;
        assert_eq!(made["trackIds"].as_array().unwrap().len(), 5000);
        assert_eq!(made["importedFrom"]["youtubePlaylistId"], "PLmock123");
        for bad in [import("RDmock", &songs[..1]), import("PLmock123", &[]), json!({})] {
            assert_eq!(s.status(Method::POST, "/api/import", bad).await, 400);
        }
    }

    #[tokio::test]
    async fn plays_make_the_history_the_resume_card_and_the_recent_songs() {
        let s = app().await;
        assert_eq!(s.get("/api/plays/last").await, Value::Null);
        for n in 1..=3 {
            let report = json!({
                "track": song(n, "A"), "playedAt": n * 1000, "msListened": 5, "positionMs": 9, "ended": false,
            });
            assert_eq!(
                s.status(Method::PUT, &format!("/api/plays/play_000{n}"), report).await,
                204
            );
        }
        let page = s.get("/api/history?limit=2").await;
        assert_eq!(
            (titles(&page["entries"]), &page["next"]),
            (vec!["Mock Song 3", "Mock Song 2"], &json!(2000))
        );
        let page = s.get("/api/history?limit=2&before=2000").await;
        assert_eq!((titles(&page["entries"]), &page["next"]), (vec!["Mock Song 1"], &Value::Null));
        assert_eq!(s.get("/api/plays/last").await["positionMs"], 9);
        assert_eq!(s.get("/api/recent?limit=1").await, json!([song(3, "A")]));
        for bad in [
            "/api/history?limit=0",
            "/api/history?limit=201",
            "/api/history?before=x",
            "/api/recent?limit=-1",
        ] {
            assert_eq!(s.status(Method::GET, bad, Value::Null).await, 400, "{bad}");
        }
        assert_eq!(
            s.status(Method::PUT, "/api/plays/play_0004", json!({ "track": song(4, "A") })).await,
            400
        );
        assert_eq!(s.status(Method::PUT, "/api/plays/short", json!({})).await, 400);
    }

    #[tokio::test]
    async fn downloads_are_queued_listed_revealed_and_removed() {
        let mut s = app().await;
        let list = s.ok(Method::POST, "/api/downloads", json!({ "tracks": [song(1, "A")] })).await;
        assert_ne!(list[0]["status"]["state"], "done");
        let reveal = format!("/api/files/{}/reveal", id(1));
        assert_eq!(s.status(Method::POST, &reveal, json!({})).await, 404);
        s.runs.recv().await.unwrap().save(b"song", "webm");
        until(|| s.app.downloads.file(&id(1)).unwrap().is_some()).await;
        let list = s.get("/api/downloads").await;
        assert_eq!(
            (&list[0]["status"]["state"], &list[0]["status"]["bytes"]),
            (&json!("done"), &json!(4))
        );
        assert_eq!(s.status(Method::POST, &reveal, json!({})).await, 204);
        assert_eq!(*s.revealed(), [s.app.downloads.file(&id(1)).unwrap().unwrap()]);
        // A form from another website can't open windows.
        assert_eq!(s.send(Method::POST, &reveal, &[], "{}").await.status(), 415);
        assert_eq!(
            s.status(Method::DELETE, &format!("/api/downloads/{}", id(1)), Value::Null).await,
            204
        );
        assert_eq!(s.get("/api/downloads").await, json!([]));
        let local = json!({ "tracks": [{
            "id": "local:0123456789abcdef", "title": "x", "artists": [], "durationMs": 0, "artworkUrl": "",
            "kind": "local-file",
        }] });
        for bad in [local, json!({ "tracks": [] }), json!({})] {
            assert_eq!(s.status(Method::POST, "/api/downloads", bad).await, 400);
        }
    }

    #[tokio::test]
    async fn a_local_song_plays_from_its_file_and_shows_its_cover() {
        let s = app().await;
        s.folder.write("music/one.mp3", &mp3("Quiet One", "Mock Artist", "Mock Album", PNG));
        s.folder.write("music/two.wav", &wav(100, &[("INAM", "Quiet Two")]));
        let folders = json!({ "folders": [s.folder.path("music")] });
        assert!(
            s.ok(Method::PUT, "/api/local/folders", folders.clone()).await["scanning"].is_object()
        );
        until(|| s.app.local.state().unwrap().scanning.is_none()).await;
        let state = s.get("/api/local").await;
        assert_eq!(
            (&state["folders"], &state["lastScan"]["songs"]),
            (&folders["folders"], &json!(2))
        );
        let song = |title: &str| {
            let list = state["tracks"].as_array().unwrap();
            list.iter().find(|t| t["track"]["title"] == title).unwrap()["track"].clone()
        };
        let (one, two) = (song("Quiet One"), song("Quiet Two"));
        let cover = s.send(Method::GET, one["artworkUrl"].as_str().unwrap(), &[], "").await;
        assert_eq!(
            (cover.status().as_u16(), &cover.headers()[CONTENT_TYPE]),
            (200, &"image/png".parse().unwrap())
        );
        assert_eq!(crate::testing::read(cover).await, PNG);
        let none = format!("/api/local/{}/cover", two["id"].as_str().unwrap());
        assert_eq!(s.status(Method::GET, &none, Value::Null).await, 404);
        assert_eq!(
            s.status(Method::GET, &format!("/api/local/{}/cover", id(1)), Value::Null).await,
            400
        );
        let stream = format!("/stream/{}", two["id"].as_str().unwrap());
        let part = s.send(Method::GET, &stream, &[("range", "bytes=8-11")], "").await;
        assert_eq!(
            (part.status().as_u16(), crate::testing::read(part).await),
            (206, b"WAVE".to_vec())
        );
        std::fs::remove_file(s.folder.path("music/two.wav")).unwrap();
        assert_eq!(s.status(Method::GET, &stream, Value::Null).await, 404);
        assert_eq!(
            s.status(Method::PUT, "/api/local/folders", json!({ "folders": ["songs"] })).await,
            400
        );
        assert_eq!(s.status(Method::POST, "/api/local/scan", Value::Null).await, 202);
    }
}
