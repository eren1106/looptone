//! What the server and the page say to each other, and the checks on what the page sends. The
//! page's half of the same shapes is packages/core/src/types.ts: change both together.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;

use serde::{Serialize, Serializer};
use serde_json::Value;

/// A YouTube video.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct VideoId(Arc<str>);

/// Which song, from either source: a YouTube video id, or "local:" and a hash of the path for a
/// file on this computer. The two never collide: a video id has no colon.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct TrackId(Arc<str>);

const LOCAL_PREFIX: &str = "local:";

fn is_video_id(value: &str) -> bool {
    value.len() == 11 && value.bytes().all(is_id_byte)
}

/// The letters YouTube makes its ids of.
pub fn is_id_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

impl VideoId {
    /// Untrusted text as a video id. None when the shape is wrong.
    pub fn parse(value: &str) -> Option<VideoId> {
        is_video_id(value).then(|| VideoId(value.into()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TrackId {
    /// Untrusted text as a track id. None when it is neither shape.
    pub fn parse(value: &str) -> Option<TrackId> {
        let local = value.strip_prefix(LOCAL_PREFIX).is_some_and(|hash| {
            hash.len() == 16
                && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        });
        (local || is_video_id(value)).then(|| TrackId(value.into()))
    }

    /// The id of a file on this computer, from the 16 hex digits that stand for its path.
    pub fn local(hash: &str) -> TrackId {
        TrackId(format!("{LOCAL_PREFIX}{hash}").into())
    }

    /// An id read back from the library, which only holds checked ones.
    pub fn stored(value: &str) -> TrackId {
        TrackId(value.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn is_local(&self) -> bool {
        self.0.starts_with(LOCAL_PREFIX)
    }

    /// The YouTube video the song plays from. None for a file on this computer.
    pub fn video(&self) -> Option<VideoId> {
        (!self.is_local()).then(|| VideoId(self.0.clone()))
    }
}

impl From<VideoId> for TrackId {
    fn from(id: VideoId) -> TrackId {
        TrackId(id.0)
    }
}

impl fmt::Display for VideoId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl fmt::Display for TrackId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl Serialize for TrackId {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

/// The upload a YouTube song comes from (ladder.rs), or a file on this computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum TrackKind {
    OfficialAudio,
    OfficialLyricVideo,
    FanLyricVideo,
    MusicVideo,
    Live,
    LocalFile,
}

impl TrackKind {
    const ALL: [(&'static str, TrackKind); 6] = [
        ("official-audio", TrackKind::OfficialAudio),
        ("official-lyric-video", TrackKind::OfficialLyricVideo),
        ("fan-lyric-video", TrackKind::FanLyricVideo),
        ("music-video", TrackKind::MusicVideo),
        ("live", TrackKind::Live),
        ("local-file", TrackKind::LocalFile),
    ];

    pub fn parse(value: &str) -> Option<TrackKind> {
        Self::ALL.iter().find(|(name, _)| *name == value).map(|(_, kind)| *kind)
    }

    pub fn as_str(self) -> &'static str {
        Self::ALL.iter().find(|(_, kind)| *kind == self).map_or("", |(name, _)| name)
    }
}

/// An artist a song credits, or the album it is on. The id is "" when YouTube gave only a name.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Named {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: TrackId,
    pub title: String,
    pub artists: Vec<Named>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<Named>,
    /// 0 when the length is unknown.
    pub duration_ms: i64,
    /// A web address, a path on this server (a local file's cover), or "" for none.
    pub artwork_url: String,
    pub kind: TrackKind,
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

fn parse_named(value: &Value) -> Option<Named> {
    Some(Named { id: text(value, "id")?.to_owned(), name: text(value, "name")?.to_owned() })
}

/// A web address, or a path on this server. Never "//host", or another scheme such as javascript:.
fn is_artwork_url(url: &str) -> bool {
    url.starts_with("https://")
        || url.starts_with("http://")
        || (url.starts_with('/') && !url.starts_with("//"))
}

/// A year. No song is longer, and nobody listens to one for longer. A number above it is nonsense,
/// and would break the totals it goes into.
const MAX_MS: i64 = 365 * 24 * 3_600_000;

/// Untrusted JSON as a song. None when any field has the wrong shape.
pub fn parse_track(value: &Value) -> Option<Track> {
    let id = TrackId::parse(text(value, "id")?)?;
    let artists = value.get("artists")?.as_array()?;
    let artists = artists.iter().map(parse_named).collect::<Option<Vec<_>>>()?;
    let album = match value.get("album") {
        None => None,
        Some(album) => Some(parse_named(album).filter(|a| !a.id.is_empty())?),
    };
    let duration = value.get("durationMs")?.as_f64()?;
    if !(0.0..=MAX_MS as f64).contains(&duration) {
        return None;
    }
    let artwork_url = text(value, "artworkUrl")?;
    if !artwork_url.is_empty() && !is_artwork_url(artwork_url) {
        return None;
    }
    let kind = TrackKind::parse(text(value, "kind")?)?;
    // A file on this computer is "local-file", and only that is.
    if id.is_local() != (kind == TrackKind::LocalFile) {
        return None;
    }
    Some(Track {
        id,
        title: text(value, "title")?.to_owned(),
        artists,
        album,
        duration_ms: duration.round() as i64,
        artwork_url: artwork_url.to_owned(),
        kind,
    })
}

/// A whole number that is not negative, as JSON holds it: 5 and 5.0 are the same.
pub fn parse_count(value: &Value) -> Option<i64> {
    /// The largest whole number JavaScript holds exactly.
    const MAX: f64 = 9_007_199_254_740_991.0;
    let n = value.as_f64()?;
    (n.fract() == 0.0 && (0.0..=MAX).contains(&n)).then_some(n as i64)
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistSummary {
    pub id: String,
    pub name: String,
    pub artwork_url: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumSummary {
    pub id: String,
    pub title: String,
    /// For example "Single • 2025" or "Album • Mock Artist".
    pub subtitle: String,
    pub artwork_url: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Artist {
    #[serde(flatten)]
    pub summary: ArtistSummary,
    pub top_songs: Vec<Track>,
    pub albums: Vec<AlbumSummary>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Album {
    #[serde(flatten)]
    pub summary: AlbumSummary,
    pub artist: String,
    pub tracks: Vec<Track>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub songs: Vec<Track>,
    pub artists: Vec<ArtistSummary>,
    /// YouTube Music's top result when that is an artist, as for a search of an artist's name.
    pub top_artist: Option<ArtistSummary>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Charts {
    pub trending: Vec<Track>,
    pub new_releases: Vec<AlbumSummary>,
}

/// A song in a collection, and when it went in.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedTrack {
    pub track: Track,
    pub added_at: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedFrom {
    pub youtube_playlist_id: String,
    pub imported_at: i64,
}

/// A playlist without its songs: what the sidebar, the library and the add-to-playlist menu need.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistSummary {
    pub id: String,
    pub name: String,
    /// The songs in playlist order. Gives the count, and which songs the playlist holds.
    pub track_ids: Vec<TrackId>,
    /// The sum of the known song lengths.
    pub duration_ms: i64,
    /// Up to 4 different pictures for the cover, in playlist order.
    pub covers: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imported_from: Option<ImportedFrom>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Playlist {
    #[serde(flatten)]
    pub summary: PlaylistSummary,
    pub tracks: Vec<SavedTrack>,
}

/// One listen, reported by the page again as it goes on. The last report wins.
#[derive(Clone, Debug, PartialEq)]
pub struct PlayReport {
    pub track: Track,
    /// When the listen started.
    pub played_at: i64,
    /// Time actually heard. Seeking does not count.
    pub ms_listened: i64,
    /// Where the song is now, for the resume card.
    pub position_ms: i64,
    /// The song played to its end.
    pub ended: bool,
}

pub fn parse_play_report(value: &Value) -> Option<PlayReport> {
    Some(PlayReport {
        track: parse_track(value.get("track")?)?,
        played_at: parse_count(value.get("playedAt")?)?,
        ms_listened: parse_count(value.get("msListened")?).filter(|ms| *ms <= MAX_MS)?,
        position_ms: parse_count(value.get("positionMs")?)?,
        ended: value.get("ended")?.as_bool()?,
    })
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub track: Track,
    pub played_at: i64,
    pub ms_listened: i64,
    pub ended: bool,
}

/// `next` is the `before` of the next page, None on the last page.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct HistoryPage {
    pub entries: Vec<HistoryEntry>,
    pub next: Option<i64>,
}

/// The song to offer on the resume card.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastPlay {
    pub track: Track,
    pub played_at: i64,
    pub position_ms: i64,
}

/// A music video swapped for the official audio of the same song.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ImportSwap {
    pub from: Track,
    pub to: Track,
}

/// One original YouTube entry and the playable Looptone track it resolves to.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSourceTrack {
    pub source_video_id: String,
    pub track: Track,
    pub position: usize,
}

/// What importing a YouTube playlist would save.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub youtube_playlist_id: String,
    pub name: String,
    /// The songs to save in playlist order, after the swaps, each song once.
    pub tracks: Vec<Track>,
    /// Every available source entry, including entries collapsed as duplicate songs.
    pub source_tracks: Vec<ImportSourceTrack>,
    pub duration_ms: i64,
    pub swaps: Vec<ImportSwap>,
    /// Deleted or blocked videos, left out.
    pub skipped: usize,
    /// Videos left out because the same song came earlier in the playlist.
    pub duplicates: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DownloadStatus {
    Queued,
    Downloading { percent: u8 },
    Done { bytes: i64, saved_at: i64 },
    Failed { reason: String },
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Download {
    pub track: Track,
    pub requested_at: i64,
    pub status: DownloadStatus,
}

/// A suggested song and the line that says why it is there.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Suggestion {
    pub track: Track,
    pub why: String,
}

/// The languages the owner can pick on first launch. Each points Home's charts at a country.
pub const LANGUAGES: [&str; 10] = [
    "mandarin",
    "cantonese",
    "english",
    "malay",
    "hokkien",
    "korean",
    "japanese",
    "hindi",
    "tamil",
    "other",
];

/// What the owner picked on first launch.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct TastePicks {
    pub languages: Vec<String>,
    pub artists: Vec<ArtistSummary>,
}

const MAX_PICKED_ARTISTS: usize = 50;

/// Untrusted JSON as picks. None when any field has the wrong shape. Repeats are dropped.
pub fn parse_taste_picks(value: &Value) -> Option<TastePicks> {
    let mut picks = TastePicks::default();
    for language in value.get("languages")?.as_array()? {
        let language = language.as_str().filter(|l| LANGUAGES.contains(l))?;
        if !picks.languages.iter().any(|l| l == language) {
            picks.languages.push(language.to_owned());
        }
    }
    let artists = value.get("artists")?.as_array()?;
    if artists.len() > MAX_PICKED_ARTISTS {
        return None;
    }
    for artist in artists {
        let named = parse_named(artist).filter(|a| !a.id.is_empty())?;
        let artwork_url = text(artist, "artworkUrl")?;
        if !artwork_url.is_empty() && !is_artwork_url(artwork_url) {
            return None;
        }
        if !picks.artists.iter().any(|a| a.id == named.id) {
            picks.artists.push(ArtistSummary {
                id: named.id,
                name: named.name,
                artwork_url: artwork_url.to_owned(),
            });
        }
    }
    Some(picks)
}

/// The most played songs, each with its plays.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RankedSong {
    pub track: Track,
    pub plays: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RankedArtist {
    pub id: String,
    pub name: String,
    pub artwork_url: String,
    pub plays: u32,
}

/// A year of days for the heatmap, each with the minutes listened. Silent days are left out.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Calendar {
    pub start: String,
    pub end: String,
    pub minutes: BTreeMap<String, i64>,
}

/// Days in a row with a play.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Streak {
    pub current: u32,
    pub best: u32,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn song() -> Value {
        json!({
            "id": "jNQXAC9IVRw", "title": "Mock Song", "artists": [{ "id": "", "name": "Mock Artist" }],
            "durationMs": 1000.4, "artworkUrl": "", "kind": "official-audio",
        })
    }
    fn with(key: &str, value: Value) -> Value {
        let mut song = song();
        song[key] = value;
        song
    }

    #[test]
    fn ids_are_eleven_letters_or_a_local_hash() {
        assert!(TrackId::parse("jNQXAC9IVRw").is_some_and(|id| id.video().is_some()));
        assert!(TrackId::parse("local:0123456789abcdef").is_some_and(|id| id.video().is_none()));
        for bad in
            ["", "short", "jNQXAC9IVR!", "local:nothex", "local:0123456789ABCDEF", "é1234567890"]
        {
            assert_eq!(TrackId::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_song_is_read_back_as_it_was_sent() {
        let track = parse_track(&song()).unwrap();
        assert_eq!(track.duration_ms, 1000);
        let mut sent = song();
        sent["durationMs"] = json!(1000);
        assert_eq!(serde_json::to_value(&track).unwrap(), sent);
        let album = json!({ "id": "MPRE1", "name": "Mock Album" });
        assert_eq!(parse_track(&with("album", album)).unwrap().album.unwrap().name, "Mock Album");
    }

    #[test]
    fn a_song_with_one_wrong_field_is_refused() {
        for (key, value) in [
            ("id", json!("bad")),
            ("title", json!(7)),
            ("artists", json!([{ "id": "x" }])),
            ("album", json!({ "id": "", "name": "No id" })),
            ("album", Value::Null),
            ("durationMs", json!(-1)),
            ("durationMs", json!(1e20)),
            ("durationMs", json!("1000")),
            ("artworkUrl", json!("javascript:alert(1)")),
            ("artworkUrl", json!("//evil.test/a.jpg")),
            ("kind", json!("cassette")),
            ("kind", json!("local-file")),
        ] {
            assert_eq!(parse_track(&with(key, value.clone())), None, "{key} = {value}");
        }
        assert_eq!(parse_track(&json!([])), None);
        assert!(parse_track(&with("artworkUrl", json!("/api/local/x/cover"))).is_some());
    }

    #[test]
    fn counts_are_whole_and_not_negative() {
        assert_eq!(parse_count(&json!(5)), Some(5));
        assert_eq!(parse_count(&json!(5.0)), Some(5));
        for bad in [json!(-1), json!(1.5), json!("5"), json!(1e17), Value::Null] {
            assert_eq!(parse_count(&bad), None, "{bad}");
        }
    }

    #[test]
    fn picks_keep_each_language_and_artist_once() {
        let artist = |id: &str| json!({ "id": id, "name": "Mock", "artworkUrl": "" });
        let picks = parse_taste_picks(&json!({
            "languages": ["english", "malay", "english"], "artists": [artist("UC1"), artist("UC1"), artist("UC2")],
        }));
        let picks = picks.unwrap();
        assert_eq!(picks.languages, ["english", "malay"]);
        assert_eq!(picks.artists.len(), 2);
        for bad in [
            json!({ "languages": ["klingon"], "artists": [] }),
            json!({ "languages": [], "artists": [artist("")] }),
            json!({ "languages": [], "artists": [{ "id": "UC1", "name": "x", "artworkUrl": "ftp://x" }] }),
            json!({ "languages": [] }),
        ] {
            assert_eq!(parse_taste_picks(&bad), None, "{bad}");
        }
    }
}
