//! Reading lyrics. LRCLIB's synced answers are LRC text: "[01:02.30]a line", one or more time tags
//! per line.

use serde::{Deserialize, Serialize};

use crate::ladder::{bare_artist, bare_title};
use crate::types::Track;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LyricLine {
    pub ms: i64,
    pub text: String,
}

/// What the lyrics panel shows. `None`: LRCLIB has no lyrics for the song yet. `Offline`: LRCLIB
/// could not be reached and none were saved before.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Lyrics {
    Synced { lines: Vec<LyricLine> },
    Plain { lines: Vec<String> },
    Instrumental,
    None,
    Offline,
}

/// The fields of an LRCLIB record that decide the lyrics. Kept in the library as this JSON.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Record {
    pub instrumental: bool,
    pub plain_lyrics: Option<String>,
    pub synced_lyrics: Option<String>,
}

/// The first number of 1 to `max` digits in `text`, and what follows it.
fn digits(text: &str, max: usize) -> Option<(&str, &str)> {
    let end = text.bytes().take_while(u8::is_ascii_digit).count();
    (1..=max).contains(&end).then(|| text.split_at(end))
}

/// The time tag `text` starts with, "[mm:ss.xx]", in ms, and what follows it.
fn time_tag(text: &str) -> Option<(i64, &str)> {
    let (minutes, rest) = digits(text.strip_prefix('[')?, 3)?;
    let (seconds, rest) = digits(rest.strip_prefix(':')?, 2)?;
    let (part, rest) = match rest.strip_prefix(['.', ':']) {
        Some(rest) => digits(rest, 3)?,
        None => ("0", rest),
    };
    let rest = rest.strip_prefix(']')?;
    let ms: i64 = format!("{part:0<3}").parse().ok()?;
    let whole: i64 = minutes.parse::<i64>().ok()? * 60 + seconds.parse::<i64>().ok()?;
    Some((whole * 1000 + ms, rest))
}

/// The ms of an "[offset:+100]" line.
fn offset_tag(line: &str) -> Option<i64> {
    let (name, rest) = line.strip_prefix('[')?.split_once(':')?;
    if !name.eq_ignore_ascii_case("offset") {
        return None;
    }
    rest.split_once(']')?.0.trim_start().parse().ok()
}

/// The timed lines of LRC text, in time order. Tags without a time ([ar:…], [length:…]) are left
/// out. A line with several time tags repeats at each. [offset:+n] makes every line n ms earlier.
pub fn parse_lrc(text: &str) -> Vec<LyricLine> {
    let mut offset = 0;
    let mut lines = Vec::new();
    for line in text.lines().map(str::trim) {
        if let Some(ms) = offset_tag(line) {
            offset = ms;
        }
        let mut times = Vec::new();
        let mut rest = line;
        while let Some((ms, after)) = time_tag(rest) {
            times.push(ms);
            rest = after;
        }
        let words = rest.trim();
        lines.extend(
            times
                .into_iter()
                .map(|ms| LyricLine { ms: (ms - offset).max(0), text: words.to_owned() }),
        );
    }
    // A stable sort keeps lines that share a time in the order the file gives them.
    lines.sort_by_key(|l| l.ms);
    lines
}

/// What an LRCLIB record says: synced lyrics first, then plain text, then instrumental.
pub fn lyrics_from(record: &Record) -> Lyrics {
    let synced = parse_lrc(record.synced_lyrics.as_deref().unwrap_or_default());
    if synced.iter().any(|l| !l.text.is_empty()) {
        return Lyrics::Synced { lines: synced };
    }
    let plain = record.plain_lyrics.as_deref().unwrap_or_default().trim_end();
    if !plain.is_empty() {
        return Lyrics::Plain { lines: plain.lines().map(|l| l.trim().to_owned()).collect() };
    }
    if record.instrumental {
        Lyrics::Instrumental
    } else {
        Lyrics::None
    }
}

/// What to ask LRCLIB for a song.
#[derive(Clone, Debug, PartialEq)]
pub struct Query {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    /// None when the length is unknown, or longer than LRCLIB takes.
    pub seconds: Option<i64>,
}

pub fn lyrics_query(track: &Track) -> Query {
    let bare = bare_title(&track.title);
    let artists: Vec<_> = track.artists.iter().map(|a| bare_artist(&a.name)).collect();
    let seconds = (track.duration_ms + 500) / 1000;
    Query {
        title: if bare.is_empty() { track.title.clone() } else { bare },
        artist: artists.join(", "),
        album: track.album.as_ref().map(|a| a.name.clone()).filter(|name| !name.is_empty()),
        seconds: (1..=3600).contains(&seconds).then_some(seconds),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(text: &str) -> Vec<(i64, String)> {
        parse_lrc(text).into_iter().map(|l| (l.ms, l.text)).collect()
    }

    #[test]
    fn lrc_lines_come_in_time_order_with_every_tag() {
        let text =
            "[ar:Mock Artist]\r\n[00:12.5] second\n[00:01.05][01:00:500]again\n[00:03]\nno tag";
        let want = [(1050, "again"), (3000, ""), (12_500, "second"), (60_500, "again")];
        assert_eq!(lines(text), want.map(|(ms, t)| (ms, t.to_owned())));
    }

    #[test]
    fn an_offset_moves_lines_earlier_but_never_before_the_start() {
        assert_eq!(
            lines("[offset: +500]\n[00:00.20]a\n[00:02]b"),
            [(0, "a".into()), (1500, "b".into())]
        );
        assert_eq!(lines("[Offset:-500]\n[00:01]a"), [(1500, "a".into())]);
        assert_eq!(lines("[offset:soon]\n[00:01]a"), [(1000, "a".into())]);
    }

    #[test]
    fn a_record_shows_synced_lines_then_plain_text_then_instrumental() {
        let record = |synced: &str, plain: &str, instrumental| Record {
            instrumental,
            plain_lyrics: Some(plain.into()),
            synced_lyrics: Some(synced.into()),
        };
        let synced = lyrics_from(&record("[00:01]la", "la", true));
        assert_eq!(
            synced,
            Lyrics::Synced { lines: vec![LyricLine { ms: 1000, text: "la".into() }] }
        );
        // Time tags with no words are no lyrics.
        let plain = lyrics_from(&record("[00:01]", " la \n\n la\n \n", true));
        assert_eq!(plain, Lyrics::Plain { lines: vec!["la".into(), "".into(), "la".into()] });
        assert_eq!(lyrics_from(&record("", " \n", true)), Lyrics::Instrumental);
        assert_eq!(lyrics_from(&Record::default()), Lyrics::None);
        assert_eq!(
            serde_json::to_value(Lyrics::Offline).unwrap(),
            serde_json::json!({ "kind": "offline" })
        );
    }
}
