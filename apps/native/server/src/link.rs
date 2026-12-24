//! YouTube links pasted into the search box: a playlist to import, or one song to show.

use serde::Serialize;
use url::Url;

use crate::types::{is_id_byte, VideoId};

/// Everything that can stop a pasted link, from reading the link to reading YouTube. The page knows
/// the same names (packages/core/src/link.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LinkProblem {
    Mix,
    Liked,
    OtherLink,
    Private,
    NoPlaylist,
    NoSong,
    Empty,
    Youtube,
}

impl LinkProblem {
    /// The problem as one line: why it happened, then what to do.
    pub fn text(self) -> &'static str {
        match self {
            LinkProblem::Mix => "Automatic mixes can't be imported. YouTube makes them for each person and they never end. Paste the link of a playlist instead.",
            LinkProblem::Liked => "Your \"Liked videos\" list is private. Looptone has no YouTube sign-in, so it can't read it. Copy the songs into a playlist on YouTube, make it unlisted, and paste its link.",
            LinkProblem::OtherLink => "This link isn't a song or a playlist. Paste the link of a song or a playlist from YouTube.",
            LinkProblem::Private => "This playlist is private. Make it unlisted on YouTube, then paste the link again.",
            LinkProblem::NoPlaylist => "This playlist doesn't exist. Check the link, or copy it again from YouTube.",
            LinkProblem::NoSong => "This song isn't available on YouTube. It may be deleted or blocked. Search for it by name instead.",
            LinkProblem::Empty => "None of the songs in this playlist can be played. They were deleted or blocked. Try another playlist.",
            LinkProblem::Youtube => "Couldn't read this from YouTube. Check your internet connection, then paste the link again.",
        }
    }
}

const HOSTS: [&str; 5] =
    ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"];

/// Why Looptone can't read a list: it is a mix or a liked list. YouTube Music's own playlists start
/// with RDCLAK and hold a fixed list; other RD ids are mixes.
fn refusal(list_id: &str) -> Option<LinkProblem> {
    if list_id == "LL" || list_id == "LM" {
        return Some(LinkProblem::Liked);
    }
    (list_id.starts_with("RD") && !list_id.starts_with("RDCLAK")).then_some(LinkProblem::Mix)
}

fn is_list_id(value: &str) -> bool {
    (2..=128).contains(&value.len()) && value.bytes().all(is_id_byte)
}

/// Untrusted text as the id of a playlist Looptone can read.
pub fn parse_list_id(value: &str) -> Option<&str> {
    (is_list_id(value) && refusal(value).is_none()).then_some(value)
}

/// The playlist a pasted link names, or why there is none to import.
pub fn playlist_in(text: &str) -> Result<String, LinkProblem> {
    let raw = text.trim();
    let lower = raw.to_ascii_lowercase();
    let whole = if lower.starts_with("http://") || lower.starts_with("https://") {
        raw.to_owned()
    } else {
        format!("https://{raw}")
    };
    let url = Url::parse(&whole).ok().filter(|_| !raw.contains(char::is_whitespace));
    let url = url
        .filter(|u| u.host_str().is_some_and(|h| HOSTS.contains(&h)))
        .ok_or(LinkProblem::OtherLink)?;
    let list = url.query_pairs().find(|(key, _)| key == "list").map(|(_, id)| id.into_owned());
    let list = list.filter(|id| is_list_id(id)).ok_or(LinkProblem::OtherLink)?;
    match refusal(&list) {
        Some(problem) => Err(problem),
        None => Ok(list),
    }
}

/// The address of a video's page, for yt-dlp.
pub fn watch_url(id: &VideoId) -> String {
    format!("https://www.youtube.com/watch?v={id}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_with_a_playlist_names_it() {
        for link in [
            "https://www.youtube.com/playlist?list=PLmock123",
            "  music.youtube.com/playlist?list=PLmock123&si=x ",
            "HTTPS://youtu.be/jNQXAC9IVRw?list=PLmock123",
            "https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PLmock123&index=2",
        ] {
            assert_eq!(playlist_in(link), Ok("PLmock123".into()), "{link}");
        }
        assert_eq!(
            playlist_in("youtube.com/playlist?list=RDCLAK5uy_mock"),
            Ok("RDCLAK5uy_mock".into())
        );
    }

    #[test]
    fn a_link_with_no_playlist_to_import_says_why() {
        let song_in_a_mix = "https://www.youtube.com/watch?v=jNQXAC9IVRw&list=RDjNQXAC9IVRw";
        assert_eq!(playlist_in(song_in_a_mix), Err(LinkProblem::Mix));
        assert_eq!(
            playlist_in("https://www.youtube.com/playlist?list=LL"),
            Err(LinkProblem::Liked)
        );
        for other in [
            "",
            "mock song",
            "https://example.test/playlist?list=PLmock123",
            "https://www.youtube.com/watch?v=jNQXAC9IVRw",
            "https://www.youtube.com/playlist?list=a b",
        ] {
            assert_eq!(playlist_in(other), Err(LinkProblem::OtherLink), "{other}");
        }
    }

    #[test]
    fn a_list_id_to_import_is_no_mix_and_no_liked_list() {
        assert_eq!(parse_list_id("PLmock123"), Some("PLmock123"));
        for bad in ["", "x", "RDmock", "LM", "PL mock", "PL/../x"] {
            assert_eq!(parse_list_id(bad), None, "{bad}");
        }
    }
}
