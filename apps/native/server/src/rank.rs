//! Recommendation scoring: the owner's own listening turned into a taste, and suggestions ranked by
//! it. Only arithmetic: recommend.rs gathers the signals and the candidates.

use std::collections::{HashMap, HashSet};

use crate::types::{Named, Suggestion, Track, TrackId};

/// One thing the owner did with a song. `Import` is a song that came in with an imported playlist:
/// a weak like. `Dislike` is "Not for me".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SignalKind {
    Like,
    Import,
    Ended,
    Play,
    Skip,
    Dislike,
}

impl SignalKind {
    fn weight(self) -> f64 {
        match self {
            SignalKind::Like => 3.0,
            SignalKind::Import | SignalKind::Ended => 1.0,
            SignalKind::Play => 0.0,
            SignalKind::Skip => -2.0,
            SignalKind::Dislike => -5.0,
        }
    }
}

pub struct Signal<'a> {
    pub track_id: &'a TrackId,
    pub artists: &'a [Named],
    pub kind: SignalKind,
    pub at: i64,
}

pub const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// A signal counts half as much after this long.
const HALF_LIFE_MS: f64 = 30.0 * DAY_MS as f64;
/// A listen that stops before this, short of the end, is a skip.
pub const SKIP_MS: i64 = 30_000;
/// This many "Not for me" songs from one artist, and the artist is no longer suggested.
const BLOCK_AFTER_DISLIKES: usize = 2;
/// A song whose own score is at or below this is not suggested: a skip in the last 30 days.
const UNWANTED_SCORE: f64 = -1.0;

pub fn play_signal(ms_listened: i64, ended: bool) -> SignalKind {
    match (ended, ms_listened < SKIP_MS) {
        (true, _) => SignalKind::Ended,
        (false, true) => SignalKind::Skip,
        (false, false) => SignalKind::Play,
    }
}

/// Artists are matched by name: one artist can come with an id from one page and none from another.
pub fn artist_key(name: &str) -> String {
    name.trim().to_lowercase()
}

#[derive(Default)]
pub struct Taste {
    pub tracks: HashMap<TrackId, f64>,
    artists: HashMap<String, f64>,
    disliked: HashSet<TrackId>,
    blocked_artists: HashSet<String>,
    last_played: HashMap<TrackId, i64>,
    /// The key of each artist the owner picked, by YouTube id. A song credits an artist by a shorter
    /// name than the artist's page ("Mock Artist" against "模擬 - Mock Artist"); the id is the same.
    picked: HashMap<String, String>,
}

impl Taste {
    /// An artist's key: a picked artist's, when the id is one, else its name's.
    fn key_of(&self, artist: Option<&Named>) -> String {
        let Some(artist) = artist else {
            return String::new();
        };
        let picked =
            self.picked.get(&artist.id).filter(|key| !artist.id.is_empty() && !key.is_empty());
        picked.cloned().unwrap_or_else(|| artist_key(&artist.name))
    }

    fn of_track(&self, id: &TrackId) -> f64 {
        self.tracks.get(id).copied().unwrap_or_default()
    }

    fn of_artist(&self, key: &str) -> f64 {
        self.artists.get(key).copied().unwrap_or_default()
    }

    /// False for a song marked "Not for me", by a blocked artist, or skipped lately.
    fn wants(&self, track: &Track) -> bool {
        !self.disliked.contains(&track.id)
            && !track.artists.iter().any(|a| self.blocked_artists.contains(&self.key_of(Some(a))))
            && self.of_track(&track.id) > UNWANTED_SCORE
    }
}

/// Sum the signals per song and per artist, each weighed down by its age. An artist the owner picked
/// on first launch counts as much as a like, and does not fade: the owner said so outright.
pub fn build_taste<'a>(
    signals: impl IntoIterator<Item = Signal<'a>>,
    now: i64,
    picked: &[Named],
) -> Taste {
    let mut taste = Taste {
        picked: picked.iter().map(|a| (a.id.clone(), artist_key(&a.name))).collect(),
        ..Taste::default()
    };
    let mut dislikes: HashMap<String, HashSet<TrackId>> = HashMap::new();
    for s in signals {
        let age = (now - s.at).max(0) as f64;
        let value = s.kind.weight() * 0.5f64.powf(age / HALF_LIFE_MS);
        *taste.tracks.entry(s.track_id.clone()).or_default() += value;
        match s.kind {
            SignalKind::Dislike => {
                taste.disliked.insert(s.track_id.clone());
            }
            SignalKind::Ended | SignalKind::Play | SignalKind::Skip => {
                let last = taste.last_played.entry(s.track_id.clone()).or_default();
                *last = s.at.max(*last);
            }
            SignalKind::Like | SignalKind::Import => {}
        }
        for artist in s.artists {
            let key = taste.key_of(Some(artist));
            if key.is_empty() {
                continue;
            }
            if s.kind == SignalKind::Dislike {
                dislikes.entry(key.clone()).or_default().insert(s.track_id.clone());
            }
            *taste.artists.entry(key).or_default() += value;
        }
    }
    for artist in picked {
        let key = artist_key(&artist.name);
        if !key.is_empty() {
            *taste.artists.entry(key).or_default() += SignalKind::Like.weight();
        }
    }
    taste.blocked_artists = dislikes
        .into_iter()
        .filter(|(_, songs)| songs.len() >= BLOCK_AFTER_DISLIKES)
        .map(|(key, _)| key)
        .collect();
    taste
}

/// A song a source offered, and the artist whose song or page led to it.
#[derive(Clone, Debug)]
pub struct Candidate {
    pub track: Track,
    pub seed: String,
}

pub struct RankOptions {
    pub now: i64,
    pub limit: usize,
    /// At most this many songs per artist.
    pub per_artist: usize,
}

/// About this share of a list goes to artists the owner does not play yet.
const NEW_SHARE: f64 = 0.3;

/// Positive and negative scores, compressed so that one huge artist does not drown the rest.
fn lift(score: f64) -> f64 {
    score.abs().ln_1p().copysign(score)
}

/// Rank candidates for the owner. A song offered by several seeds collects a point from each, more
/// when the owner likes the seed; the owner's feelings about the song and its artist add or take
/// away. Then: unwanted songs and those played in the last day go, each artist gets at most
/// `per_artist` songs, and about NEW_SHARE of the list goes to new artists, spread through it.
pub fn rank(taste: &Taste, candidates: Vec<Candidate>, options: &RankOptions) -> Vec<Suggestion> {
    struct Scored {
        track: Track,
        seed: String,
        score: f64,
        seed_lift: f64,
    }
    let mut scored: Vec<Scored> = Vec::new();
    let mut places: HashMap<TrackId, usize> = HashMap::new();
    for Candidate { track, seed } in candidates {
        let seed_lift = lift(taste.of_artist(&artist_key(&seed))).max(0.0);
        if let Some(place) = places.get(&track.id) {
            let found = &mut scored[*place];
            found.score += 1.0 + seed_lift;
            if seed_lift > found.seed_lift {
                found.seed = seed;
                found.seed_lift = seed_lift;
            }
            continue;
        }
        let own = lift(taste.of_track(&track.id));
        let artist = lift(taste.of_artist(&taste.key_of(track.artists.first())));
        places.insert(track.id.clone(), scored.len());
        scored.push(Scored { track, seed, score: 1.0 + seed_lift + own + artist, seed_lift });
    }
    scored.sort_by(|a, b| b.score.total_cmp(&a.score));

    let mut known = Vec::new();
    let mut fresh = Vec::new();
    let mut per_artist: HashMap<String, usize> = HashMap::new();
    for Scored { track, seed, .. } in scored {
        let played = taste.last_played.get(&track.id);
        if !taste.wants(&track) || played.is_some_and(|at| options.now - at < DAY_MS) {
            continue;
        }
        let key = taste.key_of(track.artists.first());
        let count = per_artist.entry(key.clone()).or_default();
        if *count >= options.per_artist {
            continue;
        }
        *count += 1;
        let list = if taste.of_artist(&key) > 0.0 { &mut known } else { &mut fresh };
        list.push(Suggestion { why: why(taste, &track, &key, &seed), track });
    }

    let mut known = known.into_iter().peekable();
    let mut fresh = fresh.into_iter().peekable();
    let mut out: Vec<Suggestion> = Vec::new();
    let mut new_taken = 0.0;
    while out.len() < options.limit {
        let wants_new = new_taken < ((out.len() + 1) as f64 * NEW_SHARE).round();
        let next = if (wants_new && fresh.peek().is_some()) || known.peek().is_none() {
            new_taken += 1.0;
            fresh.next()
        } else {
            known.next()
        };
        match next {
            Some(suggestion) => out.push(suggestion),
            None => break,
        }
    }
    out
}

fn why(taste: &Taste, track: &Track, key: &str, seed: &str) -> String {
    let artist = track.artists.first();
    let name = artist.map_or("", |a| a.name.as_str());
    if taste.of_track(&track.id) > 0.0 {
        "A song you enjoy".into()
    } else if !name.is_empty() && key == artist_key(seed) {
        format!("More from {name}")
    } else if artist.is_some_and(|a| !a.id.is_empty() && taste.picked.contains_key(&a.id)) {
        format!("You picked {name}")
    } else if taste.of_artist(key) > 0.0 {
        format!("You often play {name}")
    } else {
        format!("Fans of {seed} play this")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::TrackKind;

    const NOW: i64 = 1_000 * DAY_MS;

    fn song(n: u32, artist: &str) -> Track {
        Track {
            id: TrackId::parse(&format!("video_{n:05}")).unwrap(),
            title: format!("Mock Song {n}"),
            artists: vec![Named { id: format!("UC{artist}"), name: artist.into() }],
            album: None,
            duration_ms: 1000,
            artwork_url: String::new(),
            kind: TrackKind::OfficialAudio,
        }
    }
    fn signal(track: &Track, kind: SignalKind, days_ago: i64) -> Signal<'_> {
        Signal { track_id: &track.id, artists: &track.artists, kind, at: NOW - days_ago * DAY_MS }
    }
    fn offered(track: Track, seed: &str) -> Candidate {
        Candidate { track, seed: seed.into() }
    }
    fn ranked(taste: &Taste, candidates: Vec<Candidate>, limit: usize) -> Vec<(String, String)> {
        let options = RankOptions { now: NOW, limit, per_artist: 2 };
        let list = rank(taste, candidates, &options);
        list.into_iter().map(|s| (s.track.title, s.why)).collect()
    }

    #[test]
    fn a_signal_counts_half_as_much_after_a_month() {
        let a = song(1, "A");
        let taste = build_taste(
            [signal(&a, SignalKind::Like, 0), signal(&a, SignalKind::Like, 30)],
            NOW,
            &[],
        );
        assert!((taste.of_track(&a.id) - 4.5).abs() < 1e-9);
        assert!((taste.of_artist("a") - 4.5).abs() < 1e-9);
    }

    #[test]
    fn unwanted_and_just_played_songs_are_left_out() {
        let (disliked, skipped, today, old) =
            (song(1, "A"), song(2, "B"), song(3, "C"), song(4, "D"));
        let taste = build_taste(
            [
                signal(&disliked, SignalKind::Dislike, 0),
                signal(&skipped, SignalKind::Skip, 5),
                signal(&today, SignalKind::Ended, 0),
                signal(&old, SignalKind::Ended, 3),
            ],
            NOW,
            &[],
        );
        let all = [&disliked, &skipped, &today, &old].map(|t| offered(t.clone(), "Seed")).to_vec();
        assert_eq!(ranked(&taste, all, 9), [("Mock Song 4".into(), "A song you enjoy".into())]);
    }

    #[test]
    fn two_dislikes_block_an_artist_and_one_does_not() {
        let blocked = [song(1, "A"), song(2, "A")];
        let once = song(3, "B");
        let mut signals: Vec<_> =
            blocked.iter().map(|t| signal(t, SignalKind::Dislike, 0)).collect();
        signals.push(signal(&once, SignalKind::Dislike, 0));
        let taste = build_taste(signals, NOW, &[]);
        let list = ranked(&taste, vec![offered(song(4, "A"), "S"), offered(song(5, "B"), "S")], 9);
        assert_eq!(list, [("Mock Song 5".into(), "Fans of S play this".into())]);
    }

    #[test]
    fn each_artist_gets_two_songs_and_new_artists_get_their_share() {
        let liked = song(90, "Known");
        let taste = build_taste([signal(&liked, SignalKind::Like, 0)], NOW, &[]);
        let mut offers: Vec<_> = (1..=3).map(|n| offered(song(n, "Known"), "Known")).collect();
        offers.extend((4..=6).map(|n| offered(song(n, &format!("New {n}")), "Known")));
        let titles: Vec<_> =
            ranked(&taste, offers, 4).into_iter().map(|(title, _)| title).collect();
        assert_eq!(titles, ["Mock Song 1", "Mock Song 4", "Mock Song 2", "Mock Song 5"]);
    }

    #[test]
    fn a_picked_artist_is_known_by_id_whatever_the_song_calls_them() {
        let picked = [Named { id: "UCMock".into(), name: "模擬 - Mock".into() }];
        let taste = build_taste([], NOW, &picked);
        let list = ranked(&taste, vec![offered(song(1, "Mock"), "Other")], 9);
        assert_eq!(list, [("Mock Song 1".into(), "You picked Mock".into())]);
        let more = ranked(&taste, vec![offered(song(1, "Mock"), "模擬 - Mock")], 9);
        assert_eq!(more[0].1, "More from Mock");
    }

    #[test]
    fn a_song_offered_twice_beats_one_offered_once() {
        let offers = vec![
            offered(song(1, "A"), "X"),
            offered(song(2, "B"), "X"),
            offered(song(2, "B"), "Y"),
        ];
        assert_eq!(ranked(&Taste::default(), offers, 9)[0].0, "Mock Song 2");
    }
}
