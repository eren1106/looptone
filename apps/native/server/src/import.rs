//! Turn a YouTube playlist into the songs Looptone would save: read every entry, swap music videos
//! for the official audio where the lengths match, and keep each song once.

use std::time::Duration;

use futures_util::stream::{self, StreamExt};
use tokio::sync::Mutex;
use tokio::time::sleep;

use crate::catalog::Catalog;
use crate::error::{Error, Result};
use crate::ladder::{merge_duplicates, pick_official_audio, swap_query};
use crate::link::LinkProblem;
use crate::types::{ImportPreview, ImportSwap, Track, TrackKind};

/// Searches for official audio at once, and the wait before each. YouTube turns away a computer that
/// asks too fast. A 100-video playlist takes about half a minute.
const SWAP_SEARCHES: usize = 3;
const GAP: Duration = Duration::from_millis(if cfg!(test) { 1 } else { 250 });
/// How long an import stops searching when YouTube turns it away, and how often before it gives up
/// and keeps the videos that are left.
const PAUSE: Duration = Duration::from_millis(if cfg!(test) { 20 } else { 10_000 });
const MAX_PAUSES: usize = 3;

/// The official audio to play instead of `entry`, or None to keep it. A failed search keeps it.
/// `refusals` counts how often YouTube turned this import away. It stays locked during a pause, so
/// every search waits.
async fn official_audio(
    catalog: &Catalog,
    refusals: &Mutex<usize>,
    entry: &Track,
) -> Option<Track> {
    if entry.kind == TrackKind::OfficialAudio {
        return None;
    }
    loop {
        let before = *refusals.lock().await;
        if before > MAX_PAUSES {
            return None;
        }
        sleep(GAP).await;
        match catalog.search_songs(&swap_query(entry)).await {
            Ok(found) => return pick_official_audio(entry, &found).cloned(),
            Err(Error::TurnedAway(e)) => {
                let mut refusals = refusals.lock().await;
                // Searches turned away together share one pause.
                if *refusals == before {
                    *refusals += 1;
                    eprintln!("swap searches turned away, {} times: {e}", *refusals);
                    if *refusals <= MAX_PAUSES {
                        sleep(PAUSE).await;
                    }
                }
            }
            Err(e) => {
                eprintln!("no swap search for {}: {}", entry.id, e.message());
                return None;
            }
        }
    }
}

pub async fn preview(catalog: &Catalog, list_id: &str) -> Result<ImportPreview> {
    let source = catalog.playlist(list_id).await.map_err(|e| match e {
        Error::Link(_) => e,
        e => {
            eprintln!("playlist {list_id}: {}", e.message());
            Error::Link(LinkProblem::Youtube)
        }
    })?;
    if source.tracks.is_empty() {
        return Err(Error::Link(LinkProblem::Empty));
    }
    let entries = source.tracks.len();
    let refusals = Mutex::default();
    let swapped = stream::iter(source.tracks).map(|entry| async {
        let to = official_audio(catalog, &refusals, &entry).await;
        (entry, to)
    });
    let swapped: Vec<_> = swapped.buffered(SWAP_SEARCHES).collect().await;
    let kept = merge_duplicates(swapped, |(entry, to)| to.as_ref().unwrap_or(entry));
    let duplicates = entries - kept.len();
    let (mut tracks, mut swaps) = (Vec::new(), Vec::new());
    for (entry, to) in kept {
        tracks.push(to.clone().unwrap_or_else(|| entry.clone()));
        swaps.extend(to.map(|to| ImportSwap { from: entry, to }));
    }
    Ok(ImportPreview {
        youtube_playlist_id: list_id.to_owned(),
        name: source.name,
        duration_ms: tracks.iter().map(|track| track.duration_ms).sum(),
        tracks,
        swaps,
        skipped: source.unavailable,
        duplicates,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{fake_youtube, fake_yt_dlp, page, song, FakeYoutube, Runs};
    use serde_json::json;

    const LIST: &str = "PLmocklist0001";

    async fn setup() -> (Catalog, FakeYoutube, Runs) {
        let youtube = fake_youtube().await;
        let (yt_dlp, runs) = fake_yt_dlp();
        (Catalog::new(youtube.client(), yt_dlp), youtube, runs)
    }

    #[tokio::test]
    async fn a_music_video_becomes_the_official_audio_and_each_song_stays_once() {
        let (catalog, youtube, _) = setup().await;
        let video = |n: usize| Track { kind: TrackKind::MusicVideo, ..song(n, "A") };
        let audio = Track { title: "Mock Song 2".into(), ..song(12, "A") };
        let rows = [song(1, "A"), video(2), song(12, "A"), video(3)];
        let rows = [rows.iter().map(page::song_row).collect(), vec![page::blocked_row()]].concat();
        youtube.page(
            "browse",
            LIST,
            page::playlist("Mock List", "6 songs • 12 minutes", rows, None),
        );
        youtube.page("search", "Mock Song 2", page::search(vec![page::song_row(&audio)]));
        // The search for song 3 fails: the video stays.
        let found = preview(&catalog, LIST).await.unwrap();
        assert_eq!(found.tracks, [song(1, "A"), audio.clone(), video(3)]);
        assert_eq!(found.swaps, [ImportSwap { from: video(2), to: audio }]);
        // One blocked video, and one that only the count on the page knows of.
        assert_eq!((found.skipped, found.duplicates, found.duration_ms), (2, 1, 600_000));
        assert_eq!((found.name.as_str(), found.youtube_playlist_id.as_str()), ("Mock List", LIST));
    }

    #[tokio::test]
    async fn an_import_pauses_when_youtube_turns_it_away_and_gives_up_in_the_end() {
        let (catalog, youtube, _) = setup().await;
        let video = |n: usize| Track { kind: TrackKind::MusicVideo, ..song(n, "A") };
        let videos: Vec<_> = (1..=9).map(video).collect();
        let rows = videos.iter().map(page::song_row).collect();
        youtube.page("browse", LIST, page::playlist("Mock List", "", rows, None));
        let audio = Track { title: "Mock Song 1".into(), ..song(12, "A") };
        youtube.page("search", "Mock Song", page::search(vec![page::song_row(&audio)]));

        // Two searches turned away together: one pause, and both are asked again.
        youtube.turn_away("Mock Song", 2);
        let start = std::time::Instant::now();
        let found = preview(&catalog, LIST).await.unwrap();
        assert!(start.elapsed() >= PAUSE);
        assert_eq!(found.tracks[0], audio);
        let searches = || youtube.tube().asked.iter().filter(|(kind, _)| kind == "search").count();
        assert_eq!(searches(), 9 + 2);

        // Always turned away: the import still ends, with every video kept.
        youtube.turn_away("Mock Song", u32::MAX);
        let found = preview(&catalog, LIST).await.unwrap();
        assert_eq!(found.tracks, videos);
        assert!(searches() - 11 <= SWAP_SEARCHES * (MAX_PAUSES + 1), "{}", searches());
    }

    #[tokio::test]
    async fn a_playlist_without_songs_or_without_an_answer_says_so() {
        let (catalog, youtube, mut runs) = setup().await;
        youtube.page(
            "browse",
            LIST,
            page::playlist("Mock List", "", vec![page::blocked_row()], None),
        );
        assert_eq!(preview(&catalog, LIST).await, Err(Error::Link(LinkProblem::Empty)));
        youtube.tube().answers.clear();
        let ended = async { runs.recv().await.unwrap().fail("ERROR: Mock trouble") };
        let (found, ()) = tokio::join!(preview(&catalog, LIST), ended);
        assert_eq!(found, Err(Error::Link(LinkProblem::Youtube)));
        // YouTube Music shows an empty page, and YouTube's own site says why.
        let private = json!({ "alerts": [{ "text": "This playlist is private." }] });
        youtube.page("browse", "\"WEB_REMIX\"", json!({}));
        youtube.page("browse", "\"WEB\"", private);
        assert_eq!(preview(&catalog, LIST).await, Err(Error::Link(LinkProblem::Private)));
    }
}
