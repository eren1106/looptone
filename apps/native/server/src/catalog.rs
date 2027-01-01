//! YouTube Music's catalog: search, artists, albums, charts, playlists and what plays next. When
//! YouTube Music can't be read, yt-dlp still finds songs and reads playlists.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use serde_json::{json, Value};

use crate::error::{Error, Result};
use crate::link::LinkProblem;
use crate::pages::{self, CountryCharts, PlaylistReader, YoutubePlaylist};
use crate::types::{
    Album, AlbumSummary, Artist, ArtistSummary, Charts, SearchResults, Track, VideoId,
};
use crate::youtube::Youtube;
use crate::ytdlp::YtDlp;

/// YouTube Music's own codes for its "Songs" and "Artists" search buttons.
pub const SONGS: &str = "EgWKAQIIAQ%3D%3D";
pub const ARTISTS: &str = "EgWKAQIgAQ%3D%3D";
/// A playlist holds at most 5,000 songs, 100 to a page.
const MAX_PAGES: usize = 60;
/// Before a search YouTube turned away is asked again.
const SEARCH_AGAIN: Duration = Duration::from_millis(if cfg!(test) { 5 } else { 1000 });
/// A refusal slower than this is no hiccup. YouTube holds each search of a computer it blocks for
/// about nine seconds, and asking again at once gets the same answer.
const HICCUP: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 3000 });

pub struct Catalog {
    youtube: Arc<Youtube>,
    yt_dlp: YtDlp,
}

fn page_id(id: &str, kind: &str) -> Result<Value> {
    if id.starts_with(kind) && pages::is_page_id(id) {
        Ok(json!({ "browseId": id }))
    } else {
        Err(Error::bad("page id"))
    }
}

/// Why a playlist can't be read, from YouTube's or yt-dlp's words. None when they don't say.
fn problem_in(words: &str) -> Option<Error> {
    if words.contains("private") {
        return Some(Error::Link(LinkProblem::Private));
    }
    words.contains("does not exist").then_some(Error::Link(LinkProblem::NoPlaylist))
}

/// The start of what yt-dlp said went wrong.
fn first_words(text: &str) -> String {
    text.trim().chars().take(300).collect()
}

impl Catalog {
    pub fn new(youtube: Arc<Youtube>, yt_dlp: YtDlp) -> Catalog {
        Catalog { youtube, yt_dlp }
    }

    /// The search without a filter gives only the top result: its own songs and artists are too few
    /// and mixed with fan profiles, so the filtered searches still fill the lists.
    pub async fn search(&self, query: &str) -> Result<SearchResults> {
        let (songs, artists, top_artist) = tokio::join!(
            self.search_twice(query, Some(SONGS)),
            self.search_twice(query, Some(ARTISTS)),
            self.search_top_artist(query),
        );
        let songs = match songs {
            Ok(page) => pages::found_songs(&page),
            Err(e) => {
                eprintln!("YouTube Music could not search, trying yt-dlp: {}", e.message());
                match (self.yt_dlp_search(query).await, e) {
                    // The page doesn't ask again after a 429, and says that YouTube is the cause.
                    (Err(backup), Error::TurnedAway(e)) => {
                        eprintln!("{}", backup.message());
                        return Err(Error::Refused(StatusCode::TOO_MANY_REQUESTS, e));
                    }
                    (found, _) => found?,
                }
            }
        };
        if let Err(e) = &artists {
            eprintln!("YouTube Music could not find artists: {}", e.message());
        }
        Ok(SearchResults {
            songs,
            artists_failed: artists.is_err(),
            artists: artists.map_or(Vec::new(), |page| pages::found_artists(&page)),
            top_artist,
        })
    }

    /// A search that is asked once more when YouTube turns it away at once.
    async fn search_twice(&self, query: &str, filter: Option<&str>) -> Result<Value> {
        let asked = Instant::now();
        match self.youtube.search(query, filter).await {
            Err(Error::TurnedAway(_)) if asked.elapsed() < HICCUP => {
                tokio::time::sleep(SEARCH_AGAIN).await;
                self.youtube.search(query, filter).await
            }
            answer => answer,
        }
    }

    /// YouTube Music's top result when it is an artist. A failure here only costs the artist card.
    async fn search_top_artist(&self, query: &str) -> Option<ArtistSummary> {
        match self.search_twice(query, None).await {
            Ok(page) => pages::top_artist(&page),
            Err(e) => {
                eprintln!("YouTube Music could not find the top result: {}", e.message());
                None
            }
        }
    }

    /// Songs only: official audio from the artists' own uploads.
    pub async fn search_songs(&self, query: &str) -> Result<Vec<Track>> {
        Ok(pages::found_songs(&self.youtube.search(query, Some(SONGS)).await?))
    }

    /// YouTube's own search: videos rather than YouTube Music's songs, and no artists, but enough to
    /// find a song and play it. yt-dlp's YouTube Music search takes half a minute and leaves out
    /// artists, lengths and covers, so it is no use here.
    async fn yt_dlp_search(&self, query: &str) -> Result<Vec<Track>> {
        let output =
            self.yt_dlp.run(&["--flat-playlist", "-J", &format!("ytsearch20:{query}")]).await?;
        if !output.ok {
            return Err(Error::failed(format!(
                "yt-dlp could not search: {}",
                first_words(&output.err)
            )));
        }
        Ok(pages::flat_playlist(&serde_json::from_str(&output.out)?).tracks)
    }

    pub async fn artist(&self, id: &str) -> Result<Artist> {
        let page = self.youtube.browse(page_id(id, "UC")?).await?;
        let mut artist = pages::artist(&page, id);
        if let Some(list) = pages::all_top_songs(&page) {
            self.fill_lengths(&mut artist.top_songs, list).await;
        }
        Ok(artist)
    }

    /// Artist pages give no lengths, so take them from the list. A failure here only costs those.
    async fn fill_lengths(&self, songs: &mut [Track], list: &str) {
        let page = match self.youtube.browse(json!({ "browseId": list })).await {
            Ok(page) => page,
            Err(e) => return eprintln!("No lengths for an artist's top songs: {}", e.message()),
        };
        let mut reader = PlaylistReader::default();
        reader.read(&page);
        let listed = reader.done().tracks;
        for song in songs.iter_mut().filter(|song| song.duration_ms == 0) {
            if let Some(same) = listed.iter().find(|one| one.id == song.id) {
                song.duration_ms = same.duration_ms;
            }
        }
    }

    /// Every playlist of a channel. YouTube Music's page stops at ten.
    pub async fn artist_playlists(&self, id: &str) -> Result<Vec<AlbumSummary>> {
        page_id(id, "UC")?;
        let url = format!("https://www.youtube.com/channel/{id}/playlists");
        let output = self.yt_dlp.run(&["--flat-playlist", "-J", &url]).await?;
        if !output.ok {
            let why = first_words(&output.err);
            return Err(Error::failed(format!("yt-dlp could not read {id}'s playlists: {why}")));
        }
        Ok(pages::flat_channel(&serde_json::from_str(&output.out)?))
    }

    pub async fn album(&self, id: &str) -> Result<Album> {
        Ok(pages::album(&self.youtube.browse(page_id(id, "MPR")?).await?, id))
    }

    /// One song, or None when YouTube has no such video.
    pub async fn song(&self, id: &VideoId) -> Result<Option<Track>> {
        let page = self.youtube.next(json!({ "videoId": id.as_str() })).await?;
        let first = pages::queue(&page).and_then(|songs| songs.into_iter().next());
        Ok(first.filter(|song| song.id.as_str() == id.as_str()))
    }

    /// What YouTube Music plays after a song: the song's own radio.
    pub async fn up_next(&self, id: &VideoId) -> Result<Vec<Track>> {
        let radio = json!({ "videoId": id.as_str(), "playlistId": format!("RDAMVM{id}"), "params": "wAEB" });
        let page = self.youtube.next(radio).await?;
        let songs =
            pages::queue(&page).ok_or_else(|| Error::failed("YouTube has nothing to play next"))?;
        Ok(songs.into_iter().filter(|song| song.id.as_str() != id.as_str()).collect())
    }

    /// Trending songs and new releases, in the region YouTube picks from this computer's address.
    pub async fn charts(&self) -> Result<Charts> {
        Ok(pages::explore(&self.youtube.browse(json!({ "browseId": "FEmusic_explore" })).await?))
    }

    /// One country's charts (TW, US). Unlike charts(), these follow the country asked for.
    pub async fn country_charts(&self, country: &str) -> Result<CountryCharts> {
        let ask =
            json!({ "browseId": "FEmusic_charts", "formData": { "selectedValues": [country] } });
        Ok(pages::country_charts(&self.youtube.browse(ask).await?))
    }

    /// Every page of a playlist. A private or a missing one is an `Error::Link`.
    pub async fn playlist(&self, id: &str) -> Result<YoutubePlaylist> {
        match self.music_playlist(id).await {
            Err(Error::Failed(e) | Error::TurnedAway(e)) => {
                eprintln!("YouTube Music could not read {id}, trying yt-dlp: {e}");
                self.yt_dlp_playlist(id).await
            }
            read => read,
        }
    }

    async fn music_playlist(&self, id: &str) -> Result<YoutubePlaylist> {
        let ask = json!({ "browseId": format!("VL{id}") });
        let mut page = self.youtube.browse(ask.clone()).await?;
        let Some(mut playlist) = PlaylistReader::first(&page) else {
            // An empty page. YouTube's own site says whether the playlist is private or gone.
            // Without a word from it the empty page was a fluke, and yt-dlp gets its turn.
            let words = pages::alerts(&self.youtube.browse_web(ask).await?);
            let fluke = || Error::failed("an empty page");
            return Err(problem_in(&words).unwrap_or_else(fluke));
        };
        for _ in 0..MAX_PAGES {
            let Some(key) = playlist.read(&page) else {
                break;
            };
            page = self.youtube.browse(json!({ "continuation": key })).await?;
        }
        Ok(playlist.done())
    }

    async fn yt_dlp_playlist(&self, id: &str) -> Result<YoutubePlaylist> {
        let url = format!("https://www.youtube.com/playlist?list={id}");
        let output = self.yt_dlp.run(&["--flat-playlist", "-J", &url]).await?;
        if output.ok {
            return Ok(pages::flat_playlist(&serde_json::from_str(&output.out)?));
        }
        let unsaid =
            || Error::failed(format!("yt-dlp could not read {id}: {}", first_words(&output.err)));
        Err(problem_in(&output.err.to_lowercase()).unwrap_or_else(unsaid))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{fake_youtube, fake_yt_dlp, id, page, song, FakeYoutube, Runs};
    use crate::types::TrackKind;

    async fn setup() -> (Catalog, FakeYoutube, Runs) {
        let youtube = fake_youtube().await;
        let (yt_dlp, runs) = fake_yt_dlp();
        (Catalog::new(youtube.client(), yt_dlp), youtube, runs)
    }

    fn video(n: usize) -> VideoId {
        VideoId::parse(id(n).as_str()).unwrap()
    }

    #[tokio::test]
    async fn yt_dlp_searches_when_youtube_music_cannot() {
        let (catalog, _youtube, mut runs) = setup().await;
        let entry =
            json!({ "id": id(1), "title": "Mock Song", "duration": 200, "channel": "Mock Artist" });
        let found = async {
            let run = runs.recv().await.unwrap();
            assert_eq!(run.args.last().unwrap(), "ytsearch20:mock song");
            run.end(
                &json!({ "entries": [entry, { "id": id(2), "title": "Mock Live" }] }).to_string(),
            );
        };
        let (answer, ()) = tokio::join!(catalog.search("mock song"), found);
        let answer = answer.unwrap();
        assert_eq!(
            answer.songs.iter().map(|s| (&s.id, s.kind)).collect::<Vec<_>>(),
            [(&id(1), TrackKind::MusicVideo)]
        );
        assert_eq!(
            (answer.artists, answer.artists_failed, answer.top_artist),
            (vec![], true, None)
        );

        let fails = async { runs.recv().await.unwrap().fail("ERROR: mock reason") };
        let (answer, ()) = tokio::join!(catalog.search("mock song"), fails);
        assert_eq!(answer.unwrap_err().message(), "yt-dlp could not search: ERROR: mock reason");
    }

    #[tokio::test]
    async fn a_search_youtube_turns_away_is_asked_once_more() {
        let (catalog, youtube, _runs) = setup().await;
        youtube.page("search", SONGS, page::search(vec![page::song_row(&song(1, "a"))]));
        youtube.page("search", ARTISTS, page::search(vec![page::artist_row("UC1", "Mock Artist")]));
        youtube.turn_away(ARTISTS, 1);
        let found = catalog.search("mock").await.unwrap();
        assert_eq!((found.artists.len(), found.artists_failed), (1, false));

        // Turned away twice: the songs still show, and the page hears that the artists are missing.
        youtube.turn_away(ARTISTS, 2);
        let found = catalog.search("mock").await.unwrap();
        assert_eq!(found.songs, [song(1, "a")]);
        assert_eq!((found.artists, found.artists_failed), (vec![], true));

        // A search that finds no artists has not failed.
        youtube.tube().answers.retain(|(_, words, _)| words != ARTISTS);
        youtube.page("search", ARTISTS, page::search(vec![]));
        let found = catalog.search("mock").await.unwrap();
        assert_eq!((found.artists, found.artists_failed), (vec![], false));
    }

    #[tokio::test]
    async fn a_search_of_a_blocked_computer_is_asked_once_and_says_so() {
        let (catalog, youtube, mut runs) = setup().await;
        youtube.turn_away("mock", u32::MAX);
        youtube.tube().slow = HICCUP;
        let fails = async { runs.recv().await.unwrap().fail("ERROR: mock reason") };
        let (answer, ()) = tokio::join!(catalog.search("mock"), fails);
        let blocked = Error::Refused(StatusCode::TOO_MANY_REQUESTS, "YouTube answered 403".into());
        assert_eq!(answer.unwrap_err(), blocked);
        // Songs, artists and the top result, once each.
        assert_eq!(youtube.tube().asked.len(), 3);
    }

    #[tokio::test]
    async fn a_song_is_the_one_asked_for_or_none() {
        let (catalog, youtube, _runs) = setup().await;
        youtube.page("next", id(1).as_str(), page::queue(&[song(1, "a"), song(2, "a")]));
        youtube.page("next", id(3).as_str(), page::queue(&[song(4, "a")]));
        assert_eq!(catalog.song(&video(1)).await.unwrap(), Some(song(1, "a")));
        assert_eq!(catalog.song(&video(3)).await.unwrap(), None);
        assert_eq!(catalog.up_next(&video(1)).await.unwrap(), [song(2, "a")]);
    }

    #[tokio::test]
    async fn a_page_id_of_the_wrong_kind_never_reaches_youtube() {
        let (catalog, youtube, _runs) = setup().await;
        for bad in ["MPRE1", "UC/../x", "UC 1", ""] {
            assert_eq!(catalog.artist(bad).await.unwrap_err().message(), "Bad page id");
        }
        assert!(catalog.album("UC1").await.is_err());
        assert!(youtube.tube().asked.is_empty());
    }

    #[tokio::test]
    async fn yt_dlp_lists_every_playlist_of_a_channel() {
        let (catalog, _youtube, mut runs) = setup().await;
        let reads = async {
            let run = runs.recv().await.unwrap();
            assert_eq!(run.args.last().unwrap(), "https://www.youtube.com/channel/UC1/playlists");
            let entries = json!([{ "id": "PLmock", "title": "Mock Mix" }, { "id": "PLgone" }]);
            run.end(&json!({ "entries": entries }).to_string());
        };
        let (answer, ()) = tokio::join!(catalog.artist_playlists("UC1"), reads);
        let ids: Vec<_> = answer.unwrap().into_iter().map(|p| p.id).collect();
        assert_eq!(ids, ["PLmock"]);

        let fails = async { runs.recv().await.unwrap().fail("ERROR: mock reason") };
        let (answer, ()) = tokio::join!(catalog.artist_playlists("UC1"), fails);
        assert!(answer.is_err());
        assert!(catalog.artist_playlists("UC/../x").await.is_err());
    }

    #[tokio::test]
    async fn an_artists_top_songs_take_their_length_from_the_full_list() {
        let (catalog, youtube, _runs) = setup().await;
        let unknown = |n| Track { duration_ms: 0, ..song(n, "a") };
        let top = vec![page::song_row(&unknown(1)), page::song_row(&unknown(2))];
        let mut answer = page::artist("Mock Artist", top, vec![]);
        answer["contents"][0]["musicShelfRenderer"]["title"] =
            json!({ "runs": [page::link("Top songs", "VLmock")] });
        youtube.page("browse", "\"UC1\"", answer);
        // Without the list the page still opens.
        let lengths = |artist: Artist| -> Vec<i64> {
            artist.top_songs.iter().map(|song| song.duration_ms).collect()
        };
        assert_eq!(lengths(catalog.artist("UC1").await.unwrap()), [0, 0]);

        let rows = vec![page::song_row(&song(2, "a")), page::song_row(&song(3, "a"))];
        youtube.page("browse", "VLmock", page::playlist("Top songs", "", rows, None));
        let known = song(2, "a").duration_ms;
        assert_eq!(lengths(catalog.artist("UC1").await.unwrap()), [0, known]);
    }

    #[tokio::test]
    async fn a_playlist_is_read_page_by_page() {
        let (catalog, youtube, _runs) = setup().await;
        let row = |n| page::song_row(&song(n, "a"));
        youtube.page(
            "browse",
            "VLPLmock",
            page::playlist("Mock Mix", "9 songs", vec![row(1), page::blocked_row()], Some("key-2")),
        );
        // The later pages come as one of two kinds of list.
        let more = page::playlist("", "", vec![row(2)], Some("key-3"))["contents"]
            ["musicPlaylistShelfRenderer"]["contents"]
            .take();
        youtube.page(
            "browse",
            "key-2",
            json!({ "appendContinuationItemsAction": { "continuationItems": more } }),
        );
        youtube.page(
            "browse",
            "key-3",
            json!({ "musicPlaylistShelfContinuation": { "contents": [row(3)] } }),
        );
        let list = catalog.playlist("PLmock").await.unwrap();
        assert_eq!(list.name, "Mock Mix");
        assert_eq!(list.tracks, [song(1, "a"), song(2, "a"), song(3, "a")]);
        // One entry is greyed out, and the header counts 5 that no page shows.
        assert_eq!(list.unavailable, 6);
    }

    #[tokio::test]
    async fn a_playlist_that_cannot_be_read_says_why() {
        let (catalog, youtube, mut runs) = setup().await;
        let problem = |answer: Result<YoutubePlaylist>| match answer {
            Err(Error::Link(problem)) => problem,
            other => panic!("{other:?}"),
        };
        // YouTube Music shows an empty page, and YouTube's own site says why.
        let says = |words: &str| json!({ "alerts": [{ "alertRenderer": { "text": { "simpleText": words } } }] });
        youtube.page("browse", "VLPLprivate", says("This playlist is private."));
        youtube.page("browse", "VLPLgone", says("The playlist does not exist."));
        assert_eq!(problem(catalog.playlist("PLprivate").await), LinkProblem::Private);
        assert_eq!(problem(catalog.playlist("PLgone").await), LinkProblem::NoPlaylist);

        // When neither does, yt-dlp is asked.
        youtube.page("browse", "VLPLfluke", json!({}));
        let entry = json!({ "id": id(1), "title": "Mock Song", "duration": 200 });
        let reads = async {
            let run = runs.recv().await.unwrap();
            assert_eq!(run.args.last().unwrap(), "https://www.youtube.com/playlist?list=PLfluke");
            run.end(&json!({ "title": "Mock Mix", "entries": [entry] }).to_string());
        };
        let (answer, ()) = tokio::join!(catalog.playlist("PLfluke"), reads);
        assert_eq!(answer.unwrap().tracks.len(), 1);
        let fails = async { runs.recv().await.unwrap().fail("ERROR: This playlist is Private") };
        let (answer, ()) = tokio::join!(catalog.playlist("PLfluke"), fails);
        assert_eq!(problem(answer), LinkProblem::Private);
        let fails = async { runs.recv().await.unwrap().fail("ERROR: mock reason") };
        let (answer, ()) = tokio::join!(catalog.playlist("PLfluke"), fails);
        assert_eq!(
            answer.unwrap_err().message(),
            "yt-dlp could not read PLfluke: ERROR: mock reason"
        );
    }
}
