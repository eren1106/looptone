//! Reading YouTube Music's pages: the few fields Looptone shows, out of the big answers YouTube
//! gives. Every field may be missing. Nothing past this file sees YouTube's own names.

use serde_json::Value;

use crate::types::{
    is_id_byte, Album, AlbumSummary, Artist, ArtistSummary, Charts, Named, Track, TrackKind,
    VideoId,
};

const NOTHING: Value = Value::Null;

/// What `path` leads to inside `v`, or null.
fn at<'a>(v: &'a Value, path: &str) -> &'a Value {
    v.pointer(path).unwrap_or(&NOTHING)
}

fn text_at<'a>(v: &'a Value, path: &str) -> &'a str {
    at(v, path).as_str().unwrap_or_default()
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

/// Every `name` inside `page`, in reading order.
fn find<'a>(page: &'a Value, name: &str) -> Vec<&'a Value> {
    fn look<'a>(v: &'a Value, name: &str, found: &mut Vec<&'a Value>) {
        match v {
            Value::Object(fields) => fields.iter().for_each(|(key, inner)| {
                if key == name {
                    found.push(inner);
                } else {
                    look(inner, name, found);
                }
            }),
            Value::Array(items) => items.iter().for_each(|item| look(item, name, found)),
            _ => {}
        }
    }
    let mut found = Vec::new();
    look(page, name, &mut found);
    found
}

/// The words of a text, which YouTube cuts into runs where a link starts or ends.
fn words(text: &Value) -> String {
    match text.get("runs") {
        Some(runs) => list(runs).iter().map(|run| text_at(run, "/text")).collect(),
        None => text_at(text, "/simpleText").to_owned(),
    }
}

/// The page a run of text links to: "UC…" is an artist, "MPR…" an album.
fn linked_page(run: &Value) -> &str {
    text_at(run, "/navigationEndpoint/browseEndpoint/browseId")
}

/// The runs that link to a page of this kind, as id and name.
fn links<'a>(text: &'a Value, kind: &'a str) -> impl Iterator<Item = Named> + 'a {
    let runs = list(at(text, "/runs")).iter();
    runs.filter(move |run| linked_page(run).starts_with(kind))
        .map(|run| Named {
            id: linked_page(run).to_owned(),
            name: text_at(run, "/text").to_owned(),
        })
        .filter(|named| !named.name.is_empty())
}

/// The kind of page a link opens, "MUSIC_PAGE_TYPE_ALBUM" for one.
fn page_type(link: &Value) -> &str {
    text_at(link, "/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
}

/// The widest picture in `thumbnail`, at 544 px when its host can resize it. "" for none.
fn artwork(thumbnail: &Value) -> String {
    let thumbnail = match thumbnail.get("musicThumbnailRenderer") {
        Some(inner) => at(inner, "/thumbnail"),
        None => thumbnail,
    };
    widest(list(at(thumbnail, "/thumbnails")))
}

fn widest(pictures: &[Value]) -> String {
    let width = |picture: &&Value| at(picture, "/width").as_u64().unwrap_or_default();
    let best = pictures.iter().filter(|p| !text_at(p, "/url").is_empty()).max_by_key(width);
    best.map_or(String::new(), |picture| resized(text_at(picture, "/url")))
}

/// Google's image hosts take the size in the address: "…=w120-h120-l90".
fn resized(url: &str) -> String {
    let sized = url.match_indices("=w").find_map(|(start, _)| {
        let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
        let rest = &url[start + 2..];
        let (width, rest) = rest.split_at(digits(rest));
        let rest = rest.strip_prefix("-h").filter(|_| !width.is_empty())?;
        let (height, rest) = rest.split_at(digits(rest));
        (!height.is_empty()).then(|| format!("{}=w544-h544{rest}", &url[..start]))
    });
    sized.unwrap_or_else(|| url.to_owned())
}

/// "3:05" or "1:02:03" in milliseconds. None for any other text.
fn duration_ms(text: &str) -> Option<i64> {
    let parts: Vec<&str> = text.split(':').collect();
    let digits = |p: &&str| (1..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit());
    let whole = parts.iter().all(digits);
    if !whole || !(2..=3).contains(&parts.len()) {
        return None;
    }
    let seconds =
        parts.iter().try_fold(0i64, |sum, part| Some(sum * 60 + part.parse::<i64>().ok()?))?;
    Some(seconds * 1000)
}

/// What a page says of all its songs. It fills in what a row leaves out.
#[derive(Default)]
struct Known {
    artists: Vec<Named>,
    album: Option<Named>,
    artwork_url: String,
}

/// Words an unfiltered search puts before the artist to say what the row is.
const ROW_KINDS: [&str; 3] = ["Song", "Video", "Episode"];

/// The artist as plain text, the first part of a row's second line ("Artist • Album • 3:05").
/// YouTube links an artist only when they have a page, so a singer without one has no link.
fn plain_artist(line: &str) -> Option<Named> {
    let mut parts = line.split(" • ").map(str::trim);
    let first = parts.next().unwrap_or_default();
    let name = if ROW_KINDS.contains(&first) { parts.next().unwrap_or_default() } else { first };
    (!name.is_empty()).then(|| Named { id: String::new(), name: name.to_owned() })
}

/// A list row as a song. None when it is something else, or can't be played.
fn row_track(row: &Value, known: &Known) -> Option<Track> {
    let column = |n: usize| {
        at(row, &format!("/flexColumns/{n}/musicResponsiveListItemFlexColumnRenderer/text"))
    };
    let (title, line) = (column(0), column(1));
    let first_link = at(title, "/runs/0/navigationEndpoint");
    let config =
        "/watchEndpoint/watchEndpointMusicSupportedConfigs/watchEndpointMusicConfig/musicVideoType";
    let kind = match text_at(first_link, config) {
        "MUSIC_VIDEO_TYPE_ATV" => TrackKind::OfficialAudio,
        "MUSIC_VIDEO_TYPE_OMV" | "MUSIC_VIDEO_TYPE_UGC" => TrackKind::MusicVideo,
        // An episode of a podcast.
        _ if page_type(first_link) == "MUSIC_PAGE_TYPE_NON_MUSIC_AUDIO_TRACK_PAGE" => {
            TrackKind::OfficialAudio
        }
        _ => return None,
    };
    let id = [
        at(row, "/playlistItemData/videoId"),
        at(row, "/navigationEndpoint/watchEndpoint/videoId"),
    ];
    let id = id.iter().find_map(|id| VideoId::parse(id.as_str()?))?;
    let fixed = at(row, "/fixedColumns/0/musicResponsiveListItemFixedColumnRenderer/text");
    let duration = list(at(line, "/runs")).iter().rev().chain(list(at(fixed, "/runs")));
    let mut artists: Vec<_> = links(line, "UC").collect();
    if artists.is_empty() {
        artists.clone_from(&known.artists);
    }
    if artists.is_empty() {
        artists.extend(plain_artist(&words(line)));
    }
    let song = kind == TrackKind::OfficialAudio;
    let album = links(line, "MPR").chain(links(column(2), "MPR")).next().filter(|_| song);
    let picture = artwork(at(row, "/thumbnail"));
    Some(Track {
        id: id.into(),
        title: words(title),
        artists,
        album: album.or_else(|| known.album.clone()),
        // 0 means unknown. Artist pages list songs without their length.
        duration_ms: duration
            .filter_map(|run| duration_ms(text_at(run, "/text")))
            .next()
            .unwrap_or(0),
        artwork_url: if picture.is_empty() { known.artwork_url.clone() } else { picture },
        kind,
    })
}

/// The rows of a shelf.
fn rows(shelf: &Value) -> impl Iterator<Item = &Value> {
    list(at(shelf, "/contents"))
        .iter()
        .filter_map(|item| item.get("musicResponsiveListItemRenderer"))
}

fn row_tracks(shelf: &Value, known: &Known) -> Vec<Track> {
    rows(shelf).filter_map(|row| row_track(row, known)).collect()
}

/// A list row that opens an artist's page.
fn row_artist(row: &Value) -> Option<ArtistSummary> {
    let id = text_at(row, "/navigationEndpoint/browseEndpoint/browseId");
    let name = at(row, "/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text");
    (!id.is_empty()).then(|| ArtistSummary {
        id: id.to_owned(),
        name: words(name),
        artwork_url: artwork(at(row, "/thumbnail")),
    })
}

/// The cards of a shelf that open a page.
fn cards(shelf: &Value) -> impl Iterator<Item = AlbumSummary> + '_ {
    let cards =
        list(at(shelf, "/contents")).iter().filter_map(|item| item.get("musicTwoRowItemRenderer"));
    cards.filter_map(|card| {
        let id = text_at(card, "/navigationEndpoint/browseEndpoint/browseId");
        (!id.is_empty()).then(|| AlbumSummary {
            id: id.to_owned(),
            title: words(at(card, "/title")),
            subtitle: words(at(card, "/subtitle")),
            artwork_url: artwork(at(card, "/thumbnailRenderer")),
        })
    })
}

/// The shelf with this title: a list of rows, or a carousel of cards.
fn shelf<'a>(page: &'a Value, title: &str) -> &'a Value {
    shelf_where(page, |heading| heading == title)
}

fn shelf_where(page: &Value, wanted: impl Fn(&str) -> bool) -> &Value {
    let carousel = "/header/musicCarouselShelfBasicHeaderRenderer/title";
    let mut shelves = find(page, "musicShelfRenderer")
        .into_iter()
        .map(|s| (at(s, "/title"), s))
        .chain(find(page, "musicCarouselShelfRenderer").into_iter().map(|s| (at(s, carousel), s)));
    shelves.find(|(heading, _)| wanted(&words(heading))).map_or(&NOTHING, |(_, shelf)| shelf)
}

/// The songs of a search for songs. "Did you mean" and the like come in boxes of their own.
pub fn found_songs(page: &Value) -> Vec<Track> {
    find(page, "musicShelfRenderer")
        .first()
        .map_or(Vec::new(), |s| row_tracks(s, &Known::default()))
}

/// The artists of a search for artists.
pub fn found_artists(page: &Value) -> Vec<ArtistSummary> {
    find(page, "musicShelfRenderer")
        .first()
        .map_or(Vec::new(), |s| rows(s).filter_map(row_artist).collect())
}

/// The artist in the "Top result" card of a search without a filter. None when the card is a song, a
/// video, an album or a playlist.
pub fn top_artist(page: &Value) -> Option<ArtistSummary> {
    let card = *find(page, "musicCardShelfRenderer").first()?;
    let opens = at(card, "/onTap");
    let id = text_at(opens, "/browseEndpoint/browseId");
    (page_type(opens) == "MUSIC_PAGE_TYPE_ARTIST" && !id.is_empty()).then(|| ArtistSummary {
        id: id.to_owned(),
        name: words(at(card, "/title")),
        artwork_url: artwork(at(card, "/thumbnail")),
    })
}

const ARTIST_HEADERS: [&str; 3] = [
    "/header/musicImmersiveHeaderRenderer",
    "/header/musicVisualHeaderRenderer",
    "/header/musicHeaderRenderer",
];

pub fn artist(page: &Value, id: &str) -> Artist {
    let header = ARTIST_HEADERS.iter().find_map(|path| page.pointer(path)).unwrap_or(&NOTHING);
    let name = words(at(header, "/title"));
    let known = Known {
        artists: vec![Named { id: id.to_owned(), name: name.clone() }],
        ..Known::default()
    };
    Artist {
        top_songs: row_tracks(shelf(page, "Top songs"), &known),
        albums: cards(shelf(page, "Albums")).chain(cards(shelf(page, "Singles & EPs"))).collect(),
        // "Playlists" on a channel's page, "Playlists by Mock Artist" on an artist's.
        playlists: cards(shelf_where(page, |heading| heading.starts_with("Playlists")))
            .filter_map(|card| {
                Some(AlbumSummary { id: card.id.strip_prefix("VL")?.to_owned(), ..card })
            })
            .collect(),
        summary: ArtistSummary {
            id: id.to_owned(),
            name,
            artwork_url: artwork(at(header, "/thumbnail")),
        },
    }
}

/// The page id of the full list behind an artist's top songs, whose rows do have their length.
pub fn all_top_songs(page: &Value) -> Option<&str> {
    let link = "/title/runs/0/navigationEndpoint/browseEndpoint/browseId";
    Some(text_at(shelf(page, "Top songs"), link)).filter(|id| id.starts_with("VL"))
}

/// The box at the top of an album's or a playlist's page.
fn header(page: &Value) -> Option<&Value> {
    ["musicResponsiveHeaderRenderer", "musicDetailHeaderRenderer"]
        .iter()
        .find_map(|name| find(page, name).first().copied())
}

pub fn album(page: &Value, id: &str) -> Album {
    let header = header(page).unwrap_or(&NOTHING);
    let title = words(at(header, "/title"));
    let artist = words(at(header, "/straplineTextOne"));
    let artwork_url = artwork(at(header, "/thumbnail"));
    // Album rows carry no artwork and often no artist: take them from the album.
    let known = Known {
        artists: vec![Named { id: String::new(), name: artist.clone() }],
        album: Some(Named { id: id.to_owned(), name: title.clone() }),
        artwork_url: artwork_url.clone(),
    };
    Album {
        tracks: find(page, "musicShelfRenderer")
            .first()
            .map_or(Vec::new(), |s| row_tracks(s, &known)),
        summary: AlbumSummary {
            id: id.to_owned(),
            title,
            subtitle: words(at(header, "/subtitle")),
            artwork_url,
        },
        artist,
    }
}

/// The songs YouTube Music would play, the one asked about first. None when it has no such song.
pub fn queue(page: &Value) -> Option<Vec<Track>> {
    let panel = *find(page, "playlistPanelRenderer").first()?;
    let entry = |item: &'_ Value| {
        // A song that also has a video comes in a wrapper that holds both.
        let item =
            item.pointer("/playlistPanelVideoWrapperRenderer/primaryRenderer").unwrap_or(item);
        let entry = item.get("playlistPanelVideoRenderer")?;
        let line = at(entry, "/longBylineText");
        let mut artists: Vec<_> = links(line, "UC").collect();
        let author = words(at(entry, "/shortBylineText"));
        if artists.is_empty() && !author.is_empty() {
            artists.push(Named { id: String::new(), name: author });
        }
        Some(Track {
            id: VideoId::parse(text_at(entry, "/videoId"))?.into(),
            title: words(at(entry, "/title")),
            artists,
            album: links(line, "MPR").next(),
            duration_ms: duration_ms(&words(at(entry, "/lengthText"))).unwrap_or(0),
            artwork_url: artwork(at(entry, "/thumbnail")),
            kind: TrackKind::OfficialAudio,
        })
    };
    Some(list(at(panel, "/contents")).iter().filter_map(entry).collect())
}

/// The Explore page: trending songs and new releases.
pub fn explore(page: &Value) -> Charts {
    Charts {
        trending: row_tracks(shelf(page, "Trending"), &Known::default()),
        new_releases: cards(shelf(page, "New albums & singles")).collect(),
    }
}

/// A country's top artists, and the id of its "Trending 20" playlist.
#[derive(Clone, Debug, PartialEq)]
pub struct CountryCharts {
    pub trending_list: Option<String>,
    pub top_artists: Vec<ArtistSummary>,
}

pub fn country_charts(page: &Value) -> CountryCharts {
    let trending =
        cards(shelf(page, "Video charts")).find(|card| card.title.starts_with("Trending"));
    CountryCharts {
        trending_list: trending
            .map(|card| card.id.strip_prefix("VL").unwrap_or(&card.id).to_owned()),
        top_artists: rows(shelf(page, "Top artists")).filter_map(row_artist).collect(),
    }
}

/// A YouTube playlist as read: its playable entries, and how many were deleted or blocked.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct YoutubePlaylist {
    pub name: String,
    pub tracks: Vec<Track>,
    pub unavailable: usize,
}

/// "21M views • 346 tracks • 22 hours" or "97 songs • 6 hours" → the count. 0 when absent.
fn entry_count(subtitle: &str) -> usize {
    let words: Vec<&str> = subtitle.split_whitespace().collect();
    let count = words.windows(2).find_map(|pair| {
        let unit = pair[1].trim_end_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
        let known =
            ["song", "songs", "track", "tracks", "video", "videos"].contains(&unit.as_str());
        let digits: String = pair[0].chars().filter(|c| !matches!(c, ',' | '.')).collect();
        known.then(|| digits.parse().ok()).flatten()
    });
    count.unwrap_or(0)
}

/// Reads a playlist page by page. Blocked entries come greyed out with nothing to play; deleted ones
/// are left out entirely, so only the gap between the header's count and the rows shows them.
#[derive(Default)]
pub struct PlaylistReader {
    name: String,
    counted: usize,
    rows: usize,
    tracks: Vec<Track>,
}

impl PlaylistReader {
    /// The first page. None when it is empty: YouTube Music shows no playlist there.
    pub fn first(page: &Value) -> Option<PlaylistReader> {
        let header = header(page);
        let shelf = find(page, "musicPlaylistShelfRenderer").first().copied();
        if header.is_none() && shelf.is_none_or(|s| rows(s).next().is_none()) {
            return None;
        }
        let mut reader = PlaylistReader::default();
        if let Some(header) = header {
            reader.name = words(at(header, "/title"));
            reader.counted = entry_count(&words(at(header, "/secondSubtitle")));
        }
        Some(reader)
    }

    /// Take the songs of a page, and answer with the key to the next one, or None on the last.
    pub fn read(&mut self, page: &Value) -> Option<String> {
        let shelf = ["musicPlaylistShelfRenderer", "musicPlaylistShelfContinuation"]
            .iter()
            .find_map(|name| find(page, name).first().copied());
        let more = find(page, "appendContinuationItemsAction").first().copied();
        let (shelf, items) = match (shelf, more) {
            (Some(shelf), _) => (shelf, list(at(shelf, "/contents"))),
            (None, Some(more)) => (more, list(at(more, "/continuationItems"))),
            (None, None) => return None,
        };
        for row in items.iter().filter_map(|item| item.get("musicResponsiveListItemRenderer")) {
            self.rows += 1;
            self.tracks.extend(row_track(row, &Known::default()));
        }
        let key = text_at(shelf, "/continuations/0/nextContinuationData/continuation");
        let last = items.iter().find_map(|item| item.get("continuationItemRenderer"));
        let key = match last {
            Some(item) if key.is_empty() => {
                text_at(item, "/continuationEndpoint/continuationCommand/token")
            }
            _ => key,
        };
        (!key.is_empty()).then(|| key.to_owned())
    }

    pub fn done(self) -> YoutubePlaylist {
        let hidden = self.counted.saturating_sub(self.rows);
        YoutubePlaylist {
            name: self.name,
            unavailable: self.rows - self.tracks.len() + hidden,
            tracks: self.tracks,
        }
    }
}

/// What YouTube's own site says when it shows no playlist: "This playlist is private." and the like.
pub fn alerts(page: &Value) -> String {
    at(page, "/alerts").to_string().to_lowercase()
}

/// The id YouTube knows this session by. Later requests carry it.
pub fn visitor(page: &Value) -> Option<String> {
    let id = text_at(page, "/responseContext/visitorData");
    (!id.is_empty()).then(|| id.to_owned())
}

/// `yt-dlp --flat-playlist -J`. Entries without a title or a length are deleted or private.
pub fn flat_playlist(json: &Value) -> YoutubePlaylist {
    let entries = list(at(json, "/entries"));
    let tracks: Vec<_> = entries.iter().filter_map(flat_entry).collect();
    YoutubePlaylist {
        name: text_at(json, "/title").to_owned(),
        unavailable: entries.len() - tracks.len(),
        tracks,
    }
}

/// `yt-dlp --flat-playlist -J` of a channel's playlists.
pub fn flat_channel(json: &Value) -> Vec<AlbumSummary> {
    let playlist = |entry: &Value| {
        let (id, title) = (text_at(entry, "/id"), text_at(entry, "/title"));
        (!id.is_empty() && !title.is_empty()).then(|| AlbumSummary {
            id: id.to_owned(),
            title: title.to_owned(),
            subtitle: "Playlist".into(),
            artwork_url: widest(list(at(entry, "/thumbnails"))),
        })
    };
    list(at(json, "/entries")).iter().filter_map(playlist).collect()
}

fn flat_entry(entry: &Value) -> Option<Track> {
    let title = text_at(entry, "/title");
    let gone = ["[deleted video]", "[private video]"].contains(&title.to_lowercase().as_str());
    let seconds = at(entry, "/duration").as_f64().filter(|s| *s > 0.0)?;
    if title.is_empty() || gone {
        return None;
    }
    let name = ["/channel", "/uploader"].map(|key| text_at(entry, key));
    let name = name.into_iter().find(|name| !name.is_empty());
    let channel = text_at(entry, "/channel_id");
    Some(Track {
        id: VideoId::parse(text_at(entry, "/id"))?.into(),
        title: title.to_owned(),
        artists: name
            .map(|name| Named { id: channel.to_owned(), name: name.to_owned() })
            .into_iter()
            .collect(),
        album: None,
        duration_ms: (seconds * 1000.0).round() as i64,
        artwork_url: widest(list(at(entry, "/thumbnails"))),
        kind: TrackKind::MusicVideo,
    })
}

/// True for an id that can go into a request: an artist's or an album's.
pub fn is_page_id(id: &str) -> bool {
    (1..=128).contains(&id.len()) && id.bytes().all(is_id_byte)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{id, page, song};
    use serde_json::json;

    fn row(title: &str, video_type: &str, line: Value) -> Value {
        let config = json!({ "watchEndpointMusicConfig": { "musicVideoType": video_type } });
        let plays = json!({ "watchEndpoint": { "watchEndpointMusicSupportedConfigs": config } });
        let column =
            |text| json!({ "musicResponsiveListItemFlexColumnRenderer": { "text": text } });
        json!({ "musicResponsiveListItemRenderer": {
            "playlistItemData": { "videoId": id(1) },
            "flexColumns": [
                column(json!({ "runs": [{ "text": title, "navigationEndpoint": plays }] })),
                column(json!({ "runs": line })),
            ],
        } })
    }

    fn first(row: Value) -> Track {
        found_songs(&page::search(vec![row])).remove(0)
    }

    #[test]
    fn a_row_gives_a_song_with_its_artists_album_length_and_widest_cover() {
        let dot = json!({ "text": " • " });
        let line = json!([
            page::link("Mock Artist", "UC1"), { "text": " & " }, page::link("Mock Guest", "UC2"), dot,
            page::link("Mock Album", "MPRE1"), dot, { "text": "1:02:05" }
        ]);
        let mut row = row("Mock Song", "MUSIC_VIDEO_TYPE_ATV", line);
        let pictures = json!([
            { "url": "https://img.test/a=w60-h60-l90-rj", "width": 60 },
            { "url": "https://img.test/b=w120-h120-l90-rj", "width": 120 },
            { "width": 900 },
        ]);
        row["musicResponsiveListItemRenderer"]["thumbnail"] =
            json!({ "musicThumbnailRenderer": { "thumbnail": { "thumbnails": pictures } } });
        let named = |id: &str, name: &str| Named { id: id.into(), name: name.into() };
        let expected = Track {
            id: id(1),
            title: "Mock Song".into(),
            artists: vec![named("UC1", "Mock Artist"), named("UC2", "Mock Guest")],
            album: Some(named("MPRE1", "Mock Album")),
            duration_ms: 3_725_000,
            artwork_url: "https://img.test/b=w544-h544-l90-rj".into(),
            kind: TrackKind::OfficialAudio,
        };
        assert_eq!(first(row), expected);
    }

    #[test]
    fn a_singer_without_a_page_is_read_from_the_second_line() {
        for (words, artist) in [
            ("Mock Artist • Mock Album • 3:05", "Mock Artist"),
            ("Song • Mock Artist • 3:05", "Mock Artist"),
            ("Video • Mock Artist • 2M views • 3:05", "Mock Artist"),
        ] {
            let line = words.split_inclusive(" • ").map(|part| json!({ "text": part })).collect();
            let song = first(row("Mock Song", "MUSIC_VIDEO_TYPE_UGC", line));
            assert_eq!(song.artists, [Named { id: String::new(), name: artist.into() }], "{words}");
            assert_eq!((song.kind, song.duration_ms), (TrackKind::MusicVideo, 185_000));
        }
    }

    #[test]
    fn rows_that_are_no_song_are_left_out() {
        let mut bad_id = page::song_row(&song(1, "a"));
        bad_id["musicResponsiveListItemRenderer"]["playlistItemData"]["videoId"] = json!("../x");
        let rows = vec![
            page::artist_row("UC1", "Mock Artist"),
            page::blocked_row(),
            bad_id,
            json!({ "somethingNew": {} }),
            page::song_row(&song(2, "a")),
        ];
        let found = found_songs(&page::search(rows));
        assert_eq!(found, [song(2, "a")]);
        assert_eq!(found_songs(&Value::Null), []);
        assert_eq!(found_artists(&json!({ "contents": [] })), []);
    }

    #[test]
    fn a_search_with_a_typo_shows_the_songs_not_the_box_that_corrects_it() {
        let correction = json!({ "didYouMeanRenderer": { "correctedQuery": { "runs": [{ "text": "mock song" }] } } });
        let mut answer = page::search(vec![page::song_row(&song(1, "a"))]);
        let contents = answer["contents"].as_array_mut().unwrap();
        contents.insert(0, json!({ "itemSectionRenderer": { "contents": [correction] } }));
        assert_eq!(found_songs(&answer), [song(1, "a")]);
    }

    #[test]
    fn the_top_result_is_an_artist_only_when_its_card_opens_an_artists_page() {
        let mut answer = page::top_result("UC1", "Mock Artist", "ARTIST");
        let pictures = json!([{ "url": "https://img.test/a=w120-h120-p-l90-rj", "width": 120 }]);
        answer["contents"][0]["musicCardShelfRenderer"]["thumbnail"] =
            json!({ "musicThumbnailRenderer": { "thumbnail": { "thumbnails": pictures } } });
        let expected = ArtistSummary {
            id: "UC1".into(),
            name: "Mock Artist".into(),
            artwork_url: "https://img.test/a=w544-h544-p-l90-rj".into(),
        };
        assert_eq!(top_artist(&answer), Some(expected));

        assert_eq!(top_artist(&page::top_result("MPRE1", "Mock Album", "ALBUM")), None);
        let mut video = page::top_result("", "Mock Song", "");
        video["contents"][0]["musicCardShelfRenderer"]["onTap"] =
            json!({ "watchEndpoint": { "videoId": id(1) } });
        assert_eq!(top_artist(&video), None);
        assert_eq!(top_artist(&page::search(vec![page::song_row(&song(1, "a"))])), None);
    }

    #[test]
    fn an_artists_page_has_their_songs_albums_and_singles() {
        // The rows here name no artist and no length.
        let mut row = row("Mock Song", "MUSIC_VIDEO_TYPE_ATV", json!([{ "text": "9M plays" }]));
        row["musicResponsiveListItemRenderer"]["flexColumns"][1] = json!({});
        let albums = vec![page::card("MPRE1", "Mock Album", "Album • 2026")];
        let mut answer = page::artist("Mock Artist", vec![row], albums);
        let singles =
            page::carousel("Singles & EPs", vec![page::card("MPRE2", "Mock Single", "2025")]);
        answer["contents"].as_array_mut().unwrap().push(singles);
        let artist = artist(&answer, "UC1");
        assert_eq!(artist.playlists, []);
        assert_eq!(artist.summary.name, "Mock Artist");
        let top = &artist.top_songs[0];
        assert_eq!(top.artists, [Named { id: "UC1".into(), name: "Mock Artist".into() }]);
        assert_eq!(top.duration_ms, 0);
        let albums: Vec<_> =
            artist.albums.iter().map(|a| (a.title.as_str(), a.subtitle.as_str())).collect();
        assert_eq!(albums, [("Mock Album", "Album • 2026"), ("Mock Single", "2025")]);
    }

    #[test]
    fn a_page_has_the_playlists_of_its_channel_or_artist() {
        for heading in ["Playlists", "Playlists by Mock Artist"] {
            let lists = vec![page::card("VLPLmock", "Mock Mix", "Playlist • Mock Artist")];
            let mut answer = page::artist("Mock Artist", vec![], vec![]);
            answer["contents"].as_array_mut().unwrap().push(page::carousel(heading, lists));
            let found = artist(&answer, "UC1").playlists;
            assert_eq!(
                found.iter().map(|p| (p.id.as_str(), p.title.as_str())).collect::<Vec<_>>(),
                [("PLmock", "Mock Mix")],
                "{heading}"
            );
        }
    }

    #[test]
    fn an_albums_songs_take_what_they_lack_from_the_album() {
        let songs = vec![row("Mock Song", "MUSIC_VIDEO_TYPE_ATV", json!([]))];
        let mut answer = page::album("Mock Album", "Album • 2026", "Mock Artist", songs);
        answer["header"]["musicResponsiveHeaderRenderer"]["thumbnail"] = json!({ "musicThumbnailRenderer": { "thumbnail": { "thumbnails": [{ "url": "cover", "width": 1 }] } } });
        let album = album(&answer, "MPRE1");
        assert_eq!(
            (album.artist.as_str(), album.summary.subtitle.as_str()),
            ("Mock Artist", "Album • 2026")
        );
        let song = &album.tracks[0];
        assert_eq!(song.artists[0].name, "Mock Artist");
        assert_eq!(song.album, Some(Named { id: "MPRE1".into(), name: "Mock Album".into() }));
        assert_eq!(song.artwork_url, "cover");
    }

    #[test]
    fn a_queue_unwraps_songs_that_also_have_a_video() {
        let mut answer = page::queue(&[song(1, "a"), song(2, "a")]);
        let contents = &mut answer["contents"]["playlistPanelRenderer"]["contents"];
        let wrapped = json!({ "playlistPanelVideoWrapperRenderer": { "primaryRenderer": contents[1].take() } });
        contents[1] = wrapped;
        contents.as_array_mut().unwrap().push(json!({ "automixPreviewVideoRenderer": {} }));
        assert_eq!(queue(&answer), Some(vec![song(1, "a"), song(2, "a")]));
        assert_eq!(queue(&json!({ "contents": {} })), None);
    }

    #[test]
    fn covers_are_asked_for_at_544_px_when_the_address_has_a_size() {
        for (url, expected) in [
            ("https://img.test/a=w60-h60-l90-rj", "https://img.test/a=w544-h544-l90-rj"),
            ("https://img.test/a=w1200-h1200", "https://img.test/a=w544-h544"),
            (
                "https://img.test/hq.jpg?a=wide&b=w5-h7",
                "https://img.test/hq.jpg?a=wide&b=w544-h544",
            ),
            ("https://img.test/hq.jpg", "https://img.test/hq.jpg"),
            ("https://img.test/a=w60", "https://img.test/a=w60"),
        ] {
            assert_eq!(resized(url), expected);
        }
    }

    #[test]
    fn lengths_are_read_from_clock_times_only() {
        let good = [("3:05", 185_000), ("0:07", 7_000), ("1:02:03", 3_723_000)];
        good.iter().for_each(|(text, ms)| assert_eq!(duration_ms(text), Some(*ms)));
        for text in ["", "305", "3:", ":05", "3:0x", "1:2:3:4", "2M views", "999999999999999999:00"]
        {
            assert_eq!(duration_ms(text), None, "{text}");
        }
    }

    #[test]
    fn the_entry_count_comes_in_any_of_youtubes_wordings() {
        for (subtitle, count) in [
            ("21M views • 346 tracks • 22 hours", 346),
            ("97 songs • 6 hours, 5 minutes", 97),
            ("1,204 videos", 1204),
            ("1 song • 3 minutes", 1),
            ("Playlist • 2026", 0),
            ("", 0),
        ] {
            assert_eq!(entry_count(subtitle), count, "{subtitle}");
        }
    }

    #[test]
    fn yt_dlps_playlist_leaves_out_deleted_and_private_videos() {
        let list = flat_playlist(&json!({
            "title": "Mock Mix",
            "entries": [
                { "id": id(1), "title": "Mock Song", "duration": 201.4, "channel": "Mock Artist", "channel_id": "UC1",
                  "thumbnails": [{ "url": "small", "width": 168 }, { "url": "big", "width": 336 }, { "width": 999 }] },
                { "id": id(2), "title": null, "duration": null },
                { "id": id(3), "title": "[Deleted video]", "duration": 10 },
                { "id": "bad", "title": "Mock Song", "duration": 10 },
                { "id": id(4), "title": "Mock Song 4", "duration": 90, "uploader": "Mock Uploader" },
            ],
        }));
        assert_eq!((list.name.as_str(), list.unavailable), ("Mock Mix", 3));
        let [one, two] = &list.tracks[..] else { panic!("{:?}", list.tracks) };
        assert_eq!(
            (one.duration_ms, one.artwork_url.as_str(), one.kind),
            (201_400, "big", TrackKind::MusicVideo)
        );
        assert_eq!(one.artists, [Named { id: "UC1".into(), name: "Mock Artist".into() }]);
        assert_eq!(two.artists, [Named { id: String::new(), name: "Mock Uploader".into() }]);
        assert_eq!(flat_playlist(&Value::Null), YoutubePlaylist::default());
    }
}
