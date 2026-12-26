//! YouTube Music's pages, cut down to what Looptone reads of them (../pages.rs).

use serde_json::{json, Value};

use crate::types::{Track, TrackKind};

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

/// A song's artists, and its album when it has one.
fn credits(song: &Track) -> Vec<Value> {
    let named = song.artists.iter().chain(&song.album);
    named
        .map(|n| if n.id.is_empty() { json!({ "text": n.name }) } else { link(&n.name, &n.id) })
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

pub fn album(title: &str, subtitle: &str, artist: &str, songs: Vec<Value>) -> Value {
    let header = json!({
        "title": text(title), "subtitle": text(subtitle), "straplineTextOne": text(artist),
    });
    json!({
        "header": { "musicResponsiveHeaderRenderer": header }, "contents": [shelf("", songs)],
    })
}

pub fn explore(trending: Vec<Value>, releases: Vec<Value>) -> Value {
    json!({ "contents": [carousel("Trending", trending), carousel("New albums & singles", releases)] })
}

pub fn country_charts(trending_list: &str, top_artists: Vec<Value>) -> Value {
    let trending = card(&format!("VL{trending_list}"), "Trending 20", "");
    json!({ "contents": [carousel("Video charts", vec![trending]), carousel("Top artists", top_artists)] })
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
