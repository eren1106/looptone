//! Turn a YouTube playlist into the songs Looptone would save: read every entry, swap music videos
//! for the official audio where the lengths match, and keep each song once.

use futures_util::stream::{self, StreamExt};

use crate::catalog::Catalog;
use crate::error::{Error, Result};
use crate::ladder::{merge_duplicates, normalize, pick_official_audio, swap_query};
use crate::link::LinkProblem;
use crate::types::{ImportPreview, ImportSourceTrack, ImportSwap, Track, TrackKind};

/// Searches for official audio at once. 8 keeps a 100-video playlist well under 30 s.
const SWAP_SEARCHES: usize = 8;

fn same_song(a: &Track, b: &Track) -> bool {
    if a.id == b.id {
        return true;
    }
    let title = normalize(&a.title);
    if title.is_empty() || title != normalize(&b.title) {
        return false;
    }
    let artists = |track: &Track| {
        normalize(
            &track.artists.iter().map(|artist| artist.name.as_str()).collect::<Vec<_>>().join(" "),
        )
    };
    artists(a) == artists(b)
}

/// The official audio to play instead of `entry`, or None to keep it. A failed search keeps it.
async fn official_audio(catalog: &Catalog, entry: &Track) -> Option<Track> {
    if entry.kind == TrackKind::OfficialAudio {
        return None;
    }
    match catalog.search_songs(&swap_query(entry)).await {
        Ok(found) => pick_official_audio(entry, &found).cloned(),
        Err(e) => {
            eprintln!("no swap search for {}: {}", entry.id, e.message());
            None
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
    let swapped =
        stream::iter(source.tracks.into_iter().enumerate()).map(|(position, entry)| async move {
            let to = official_audio(catalog, &entry).await;
            (position, entry, to)
        });
    let swapped: Vec<_> = swapped.buffered(SWAP_SEARCHES).collect().await;
    let kept = merge_duplicates(swapped.clone(), |(_, entry, to)| to.as_ref().unwrap_or(entry));
    let duplicates = entries - kept.len();
    // Point duplicate source entries at the canonical kept track, not their discarded upload ID.
    // This is important when a user later adds that discarded upload manually.
    let source_tracks: Vec<_> = swapped
        .iter()
        .map(|(position, entry, to)| {
            let resolved = to.as_ref().unwrap_or(entry);
            let canonical = kept
                .iter()
                .find(|(_, kept_entry, kept_to)| {
                    same_song(resolved, kept_to.as_ref().unwrap_or(kept_entry))
                })
                .map(|(_, kept_entry, kept_to)| kept_to.as_ref().unwrap_or(kept_entry))
                .unwrap_or(resolved);
            ImportSourceTrack {
                source_video_id: entry.id.to_string(),
                track: canonical.clone(),
                position: *position,
            }
        })
        .collect();
    let (mut tracks, mut swaps) = (Vec::new(), Vec::new());
    for (_, entry, to) in kept {
        tracks.push(to.clone().unwrap_or_else(|| entry.clone()));
        swaps.extend(to.map(|to| ImportSwap { from: entry, to }));
    }
    Ok(ImportPreview {
        youtube_playlist_id: list_id.to_owned(),
        name: source.name,
        duration_ms: tracks.iter().map(|track| track.duration_ms).sum(),
        tracks,
        source_tracks,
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
        assert_eq!(found.swaps, [ImportSwap { from: video(2), to: audio.clone() }]);
        // One blocked video, and one that only the count on the page knows of.
        assert_eq!((found.skipped, found.duplicates, found.duration_ms), (2, 1, 600_000));
        assert_eq!((found.name.as_str(), found.youtube_playlist_id.as_str()), ("Mock List", LIST));
        assert_eq!(found.source_tracks.len(), 4);
        assert_eq!(found.source_tracks[1].source_video_id, video(2).id.to_string());
        assert_eq!(found.source_tracks[1].track, audio);
        assert_eq!(found.source_tracks[2].track, audio);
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
