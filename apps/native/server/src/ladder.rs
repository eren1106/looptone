//! The source ladder: YouTube holds many uploads of one song, and Looptone plays the official audio
//! when one matches. These checks decide whether another upload is the same song.

use std::collections::HashSet;

use unicode_normalization::UnicodeNormalization;

use crate::types::{Track, TrackKind};

/// How far an upload's length may be from the song's length.
const LENGTH_TOLERANCE_MS: i64 = 3000;

/// Words that mark another recording or an altered version of a song.
const VERSION_WORDS: [&str; 14] = [
    "sped up",
    "slowed",
    "nightcore",
    "8d",
    "reverb",
    "cover",
    "karaoke",
    "instrumental",
    "live",
    "acoustic",
    "remix",
    "demo",
    "unplugged",
    "alternate",
];

/// Lowercase words separated by single spaces: case and punctuation do not count.
pub fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.nfkc().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() {
            out.push(c);
        } else if c != '\'' && c != '’' && !out.is_empty() && !out.ends_with(' ') {
            out.push(' ');
        }
    }
    out.truncate(out.trim_end().len());
    out
}

/// `words` appear in `text` as whole words. Both normalized.
fn has_words(text: &str, words: &str) -> bool {
    !words.is_empty() && format!(" {text} ").contains(&format!(" {words} "))
}

fn length_matches(a: i64, b: i64) -> bool {
    a > 0 && b > 0 && (a - b).abs() <= LENGTH_TOLERANCE_MS
}

/// The version words in a title, in VERSION_WORDS order.
fn version_words(title: &str) -> Vec<&'static str> {
    let words = normalize(title);
    VERSION_WORDS.into_iter().filter(|w| has_words(&words, w)).collect()
}

fn artist_names(track: &Track) -> String {
    track.artists.iter().map(|a| a.name.as_str()).collect::<Vec<_>>().join(" ")
}

/// Keep the first of each song, in order: a song is the same id, or the same artists and title once
/// case and punctuation are ignored. `track` picks the song out of each item.
pub fn merge_duplicates<T>(items: Vec<T>, track: impl Fn(&T) -> &Track) -> Vec<T> {
    let mut seen = HashSet::new();
    let mut kept = items;
    kept.retain(|item| {
        let t = track(item);
        let title = normalize(&t.title);
        let mut keys = vec![t.id.to_string()];
        if !title.is_empty() {
            keys.push(format!("{}|{title}", normalize(&artist_names(t))));
        }
        if keys.iter().any(|k| seen.contains(k)) {
            return false;
        }
        seen.extend(keys);
        true
    });
    kept
}

/// A title without what sits in brackets or after a bar: "Song (Official Video) | Label" is "Song".
pub fn bare_title(title: &str) -> String {
    let closes = |c: char| matches!(c, ')' | ']' | '】');
    let mut out = String::with_capacity(title.len());
    let mut rest = title;
    while let Some(c) = rest.chars().next() {
        let after = &rest[c.len_utf8()..];
        let end = matches!(c, '(' | '[' | '【').then(|| after.find(closes)).flatten();
        rest = match end {
            Some(at) => {
                out.push(' ');
                let close = after[at..].chars().next().map_or(0, char::len_utf8);
                &after[at + close..]
            }
            None => {
                out.push(c);
                after
            }
        };
    }
    let before_bar = out.split('|').next().unwrap_or_default();
    before_bar.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A song's title without brackets or a " - Remastered" style ending.
fn core_title(title: &str) -> String {
    bare_title(title).split(" - ").next().unwrap_or_default().to_owned()
}

/// An artist as YouTube names a channel: "Mock Artist - Topic" and "MockArtistVEVO" are "Mock Artist".
pub fn bare_artist(name: &str) -> String {
    let topic = name.len().checked_sub(5).filter(|at| name.is_char_boundary(*at));
    let name = topic
        .filter(|at| name[*at..].eq_ignore_ascii_case("topic"))
        .and_then(|at| name[..at].trim_end().strip_suffix('-'))
        .map_or(name, str::trim_end);
    name.strip_suffix("VEVO").unwrap_or(name).trim().to_owned()
}

/// What to search for to find the official audio of an upload: its artist and its bare title.
pub fn swap_query(entry: &Track) -> String {
    let bare = bare_title(&entry.title);
    let title = if bare.is_empty() { entry.title.clone() } else { bare };
    let artist = entry.artists.first().map_or(String::new(), |a| bare_artist(&a.name));
    if artist.is_empty() || has_words(&normalize(&title), &normalize(&artist)) {
        title
    } else {
        format!("{artist} {title}")
    }
}

/// The official audio to play instead of `entry`, from search results, or None to keep the entry.
/// A candidate qualifies when it is official audio, its length is within 3 s of the entry's, it has
/// the same version words (live, sped up…), its title appears in the entry's artists and title, and
/// one of its artists is named there too, spaces ignored. The title drops what YouTube adds in
/// brackets, unless it names a version: then all of it must match, so one live recording never
/// stands in for another.
pub fn pick_official_audio<'a>(entry: &Track, candidates: &'a [Track]) -> Option<&'a Track> {
    if entry.kind == TrackKind::OfficialAudio {
        return None;
    }
    let entry_words = normalize(&format!("{} {}", artist_names(entry), entry.title));
    let letters = entry_words.replace(' ', "");
    let versions = version_words(&entry.title);
    candidates.iter().find(|c| {
        c.kind == TrackKind::OfficialAudio
            && c.id != entry.id
            && length_matches(c.duration_ms, entry.duration_ms)
            && version_words(&c.title) == versions
            && {
                let title =
                    if versions.is_empty() { core_title(&c.title) } else { c.title.clone() };
                has_words(&entry_words, &normalize(&title))
            }
            && c.artists.iter().any(|a| {
                let name = normalize(&a.name).replace(' ', "");
                !name.is_empty() && letters.contains(&name)
            })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::Dice;
    use crate::types::{Named, TrackId};

    fn track(n: u32, title: &str, artist: &str, seconds: i64, kind: TrackKind) -> Track {
        Track {
            id: TrackId::parse(&format!("video_{n:05}")).unwrap(),
            title: title.into(),
            artists: vec![Named { id: String::new(), name: artist.into() }],
            album: None,
            duration_ms: seconds * 1000,
            artwork_url: String::new(),
            kind,
        }
    }
    fn video(title: &str, artist: &str) -> Track {
        track(0, title, artist, 200, TrackKind::MusicVideo)
    }
    fn audio(n: u32, title: &str, artist: &str) -> Track {
        track(n, title, artist, 201, TrackKind::OfficialAudio)
    }
    fn picked(entry: &Track, candidates: &[Track]) -> Option<String> {
        pick_official_audio(entry, candidates).map(|t| t.id.to_string())
    }

    #[test]
    fn names_lose_what_youtube_adds() {
        assert_eq!(normalize("  Don’t STOP—Now! (８D) "), "dont stop now 8d");
        assert_eq!(bare_title("Mock Song (Official Video) [4K] | Mock Label"), "Mock Song");
        assert_eq!(bare_title("Mock (never closed"), "Mock (never closed");
        assert_eq!(bare_title("【MV】模擬"), "模擬");
        assert_eq!(bare_artist("Mock Artist - Topic"), "Mock Artist");
        assert_eq!(bare_artist("MockArtistVEVO"), "MockArtist");
        assert_eq!(bare_artist("Topic"), "Topic");
        assert_eq!(bare_artist("模擬"), "模擬");
    }

    #[test]
    fn the_search_for_official_audio_names_the_artist_once() {
        assert_eq!(swap_query(&video("Mock Song (Lyrics)", "MockVEVO")), "Mock Song");
        assert_eq!(swap_query(&video("Song (Lyrics)", "Mock Artist - Topic")), "Mock Artist Song");
        assert_eq!(swap_query(&video("(untitled)", "")), "(untitled)");
    }

    #[test]
    fn a_video_gives_way_to_the_official_audio_of_the_same_song() {
        let entry = video("Mock Artist - Mock Song (Official Video)", "MockArtistVEVO");
        let same = audio(1, "Mock Song", "Mock Artist");
        assert_eq!(picked(&entry, std::slice::from_ref(&same)), Some("video_00001".into()));
        let wrong = [
            audio(2, "Mock Song (Live)", "Mock Artist"),
            audio(3, "Another Song", "Mock Artist"),
            audio(4, "Mock Song", "Somebody Else"),
            Track { duration_ms: 240_000, ..audio(5, "Mock Song", "Mock Artist") },
            Track { kind: TrackKind::MusicVideo, ..audio(6, "Mock Song", "Mock Artist") },
        ];
        assert_eq!(picked(&entry, &wrong), None);
        let unknown = |song: &Track| Track { duration_ms: 0, ..song.clone() };
        assert_eq!(picked(&unknown(&entry), &[unknown(&same)]), None);
        assert_eq!(picked(&same, &[audio(7, "Mock Song", "Mock Artist")]), None);
    }

    #[test]
    fn one_live_recording_never_stands_in_for_another() {
        let entry = video("Mock Song (Live in Mock City)", "Mock Artist");
        let elsewhere = audio(1, "Mock Song (Live at Mock Hall)", "Mock Artist");
        let there = audio(2, "Mock Song (Live in Mock City)", "Mock Artist");
        assert_eq!(picked(&entry, &[elsewhere, there]), Some("video_00002".into()));
    }

    #[derive(Clone)]
    struct Upload {
        title: &'static str,
        /// The word for another recording, and what follows it.
        version: Option<(&'static str, &'static str)>,
        wrap: usize,
        artist: &'static str,
        ms: i64,
    }

    impl Upload {
        fn any(dice: &mut Dice) -> Upload {
            let place = ["", " at Mock Hall", " in Mock City 1995"][dice.roll(3)];
            let word = VERSION_WORDS[dice.roll(VERSION_WORDS.len())];
            Upload {
                title: ["Mock Song", "Mock Song Two", "Other Mock Song"][dice.roll(3)],
                version: (dice.roll(3) > 0).then_some((word, place)),
                wrap: dice.roll(3),
                artist: ["Mock Artist", "MockArtistVEVO", "Mock Artist - Topic", "Mock Band"]
                    [dice.roll(4)],
                ms: 190_000 + dice.roll(20_001) as i64,
            }
        }

        /// Another upload that shares some of this one's details.
        fn alike(&self, dice: &mut Dice) -> Upload {
            let other = Upload::any(dice);
            Upload {
                title: if dice.roll(2) == 0 { self.title } else { other.title },
                version: if dice.roll(2) == 0 { self.version } else { other.version },
                artist: if dice.roll(2) == 0 { self.artist } else { other.artist },
                ms: if dice.roll(2) == 0 { self.ms } else { other.ms },
                wrap: other.wrap,
            }
        }

        fn full_title(&self) -> String {
            let Some((word, place)) = self.version else {
                return self.title.into();
            };
            let recording = format!("{word}{place}");
            match self.wrap {
                0 => format!("{} ({recording})", self.title),
                1 => format!("{} [{}]", self.title, recording.to_uppercase()),
                _ => format!("{} - {recording}", self.title),
            }
        }
    }

    #[test]
    fn whatever_uploads_are_called_a_video_gives_way_only_to_the_same_recording() {
        let mut dice = Dice(5);
        let mut swaps = 0;
        for _ in 0..2000 {
            let mine = Upload::any(&mut dice);
            let label = ["", " (Official Video)", " | Mock Records"][dice.roll(3)];
            let entry = Track {
                duration_ms: mine.ms,
                ..video(&format!("{}{label}", mine.full_title()), mine.artist)
            };
            let others: Vec<_> = (0..dice.roll(7)).map(|_| mine.alike(&mut dice)).collect();
            let official = |(n, u): (usize, &Upload)| Track {
                duration_ms: u.ms,
                ..audio(n as u32 + 1, &u.full_title(), &bare_artist(u.artist))
            };
            let official: Vec<_> = others.iter().enumerate().map(official).collect();
            let Some(pick) = pick_official_audio(&entry, &official) else {
                continue;
            };
            swaps += 1;
            let other = &others[official.iter().position(|t| t.id == pick.id).unwrap()];
            let (this, that) = (mine.version.unzip(), other.version.unzip());
            assert_eq!(that.0, this.0);
            // The official title may name the recording in fewer words, never in other ones.
            assert!([Some(""), None, this.1].contains(&that.1), "{:?} {:?}", this.1, that.1);
            assert_eq!(other.artist == "Mock Band", mine.artist == "Mock Band");
            assert!((other.ms - mine.ms).abs() <= 3000);
            assert!(mine.title.contains(other.title));
        }
        assert!(swaps > 100, "only {swaps} swaps");
    }

    #[test]
    fn duplicates_are_the_same_id_or_the_same_song() {
        let items = vec![
            audio(1, "Mock Song", "Mock Artist"),
            audio(2, "MOCK song!", "mock artist"),
            audio(1, "Renamed", "Mock Artist"),
            audio(3, "???", "Mock Artist"),
            audio(4, "???", "Mock Artist"),
        ];
        let kept = merge_duplicates(items, |t| t);
        let ids: Vec<_> = kept.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["video_00001", "video_00003", "video_00004"]);
    }
}
