//! The Stats page, Home's artists and one day of the heatmap, counted from every listen. A listen
//! counts as a play once it lasts 30 s or reaches the end. Days and hours are the computer's own.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use chrono::{
    DateTime, Datelike, Days, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone,
    Timelike,
};
use rusqlite::Connection;
use serde::Serialize;

use crate::error::Result;
use crate::library::{all, tracks_by_id};
use crate::rank::{artist_key, DAY_MS, SKIP_MS};
use crate::types::{ArtistSummary, Calendar, RankedArtist, RankedSong, Streak, TrackId};

const TOP: usize = 10;
const ON_REPEAT: usize = 5;
const ON_REPEAT_DAYS: i64 = 30;
const FORGOTTEN: usize = 6;
/// Artists on Home.
const FAVOURITE_ARTISTS: usize = 6;
/// Songs listed for one day of the heatmap.
const DAY_SONGS: usize = 50;
/// A liked song unplayed this long is forgotten.
const FORGOTTEN_DAYS: i64 = 90;

/// What the Stats page totals up: the last 7 or 30 days, one calendar year, or every play.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StatsRange {
    Week,
    Month,
    All,
    #[serde(untagged)]
    Year(i32),
}

impl StatsRange {
    /// A range from the address: "week", "month", "all" or a year such as "2026".
    pub fn parse(raw: &str) -> Option<StatsRange> {
        match raw {
            "week" => Some(StatsRange::Week),
            "month" => Some(StatsRange::Month),
            "all" => Some(StatsRange::All),
            _ => {
                let year = raw.len() == 4 && raw.bytes().all(|b| b.is_ascii_digit());
                year.then(|| raw.parse().ok()).flatten().map(StatsRange::Year)
            }
        }
    }

    /// The times the range covers, as of `now`: the first, and the first one after it.
    fn span(self, now: i64) -> (i64, i64) {
        match self {
            StatsRange::Week => (now - 7 * DAY_MS, i64::MAX),
            StatsRange::Month => (now - 30 * DAY_MS, i64::MAX),
            StatsRange::All => (0, i64::MAX),
            StatsRange::Year(year) => (day_start(new_year(year)), day_start(new_year(year + 1))),
        }
    }

    /// The heatmap's first and last day: the range's year, else the 52 weeks up to today.
    fn days(self, now: i64) -> (NaiveDate, NaiveDate) {
        match self {
            StatsRange::Year(year) => (new_year(year), before(new_year(year + 1), 1)),
            _ => {
                let today = local(now).date();
                (before(today, 364), today)
            }
        }
    }
}

fn new_year(year: i32) -> NaiveDate {
    NaiveDate::from_ymd_opt(year, 1, 1).unwrap_or_default()
}

fn before(day: NaiveDate, days: u64) -> NaiveDate {
    day.checked_sub_days(Days::new(days)).unwrap_or(day)
}

fn after(day: NaiveDate) -> NaiveDate {
    day.succ_opt().unwrap_or(day)
}

/// The computer's local time at `ms`.
fn local(ms: i64) -> NaiveDateTime {
    DateTime::from_timestamp_millis(ms).unwrap_or_default().with_timezone(&Local).naive_local()
}

/// When the clocks here show `time`. A time they skip becomes the first one after the skip.
fn ms_at(time: NaiveDateTime) -> i64 {
    let later = |hours| Local.from_local_datetime(&(time + TimeDelta::hours(hours))).earliest();
    (0..4).find_map(later).map_or(0, |t| t.timestamp_millis())
}

fn day_start(day: NaiveDate) -> i64 {
    ms_at(day.and_time(NaiveTime::MIN))
}

/// What part of the calendar a time falls in, for times that come in order: worked out once for each
/// part, not once for each time. `read` gives the part, and when the next one starts.
fn in_order<T: Copy + Default>(read: impl Fn(NaiveDateTime) -> (T, i64)) -> impl FnMut(i64) -> T {
    let mut part = T::default();
    let mut until = i64::MIN;
    move |at| {
        if at >= until {
            let (now, next) = read(local(at));
            part = now;
            until = next.max(at + 1);
        }
        part
    }
}

fn days_in_order() -> impl FnMut(i64) -> NaiveDate {
    in_order(|t| (t.date(), day_start(after(t.date()))))
}

fn hours_in_order() -> impl FnMut(i64) -> usize {
    in_order(|t| {
        let hour = t.date().and_time(NaiveTime::from_hms_opt(t.hour(), 0, 0).unwrap_or_default());
        (t.hour() as usize, ms_at(hour + TimeDelta::hours(1)))
    })
}

/// One listen. `song` is its place in `Listens::songs`.
struct Listen {
    song: usize,
    at: i64,
    ms: i64,
    counts: bool,
}

/// Every listen, oldest first.
struct Listens {
    songs: Vec<TrackId>,
    list: Vec<Listen>,
}

impl Listens {
    fn read(c: &Connection) -> Result<Listens> {
        let mut out = Listens { songs: Vec::new(), list: Vec::new() };
        let mut places: HashMap<TrackId, usize> = HashMap::new();
        let mut last: Option<(TrackId, usize)> = None;
        let mut statement = c.prepare_cached(
            "SELECT track_id, played_at, ms_listened, ended FROM plays ORDER BY played_at, rowid",
        )?;
        let mut rows = statement.query([])?;
        while let Some(r) = rows.next()? {
            let id = r.get_ref(0)?.as_str()?;
            let song = match &last {
                Some((known, place)) if known.as_str() == id => *place,
                _ => {
                    let id = TrackId::stored(id);
                    let place = *places.entry(id.clone()).or_insert_with(|| {
                        out.songs.push(id.clone());
                        out.songs.len() - 1
                    });
                    last = Some((id, place));
                    place
                }
            };
            let ms = r.get(2)?;
            let counts = r.get(3)? || ms >= SKIP_MS;
            out.list.push(Listen { song, at: r.get(1)?, ms, counts });
        }
        Ok(out)
    }

    /// The listens that started at `from` or later and before `to`.
    fn between(&self, (from, to): (i64, i64)) -> &[Listen] {
        let start = self.list.partition_point(|l| l.at < from);
        let end = self.list.partition_point(|l| l.at < to);
        &self.list[start..end.max(start)]
    }

    /// The counted plays of each song played in `listens`, in the order the songs come up.
    fn count(&self, listens: &[Listen]) -> Vec<Counted> {
        let mut places = vec![None; self.songs.len()];
        let mut out: Vec<Counted> = Vec::new();
        for l in listens.iter().filter(|l| l.counts) {
            let place = *places[l.song].get_or_insert_with(|| {
                out.push(Counted { song: l.song, plays: 0, first: l.at, last: l.at });
                out.len() - 1
            });
            out[place].plays += 1;
            out[place].last = l.at;
        }
        out
    }

    /// The songs with their plays, in the order given.
    fn ranked(&self, c: &Connection, songs: &[(usize, u32)]) -> Result<Vec<RankedSong>> {
        let ids: Vec<_> =
            songs.iter().map(|(song, plays)| (self.songs[*song].clone(), *plays)).collect();
        ranked(c, &ids)
    }

    fn top_songs(
        &self,
        c: &Connection,
        songs: &[Counted],
        limit: usize,
    ) -> Result<Vec<RankedSong>> {
        let top: Vec<_> = most_played(songs, limit).iter().map(|s| (s.song, s.plays)).collect();
        self.ranked(c, &top)
    }

    /// How many artists `songs` are by, and the most played. A song counts for the first artist it
    /// credits. An artist shows as their most played song has them: its spelling and its cover.
    fn top_artists(&self, c: &Connection, songs: &[Counted]) -> Result<(usize, Vec<RankedArtist>)> {
        struct Lead {
            shown: RankedArtist,
            best: u32,
            last: i64,
        }
        let ids: Vec<_> = songs.iter().map(|s| &self.songs[s.song]).collect();
        let credits: HashMap<TrackId, (Option<String>, String, String)> = all(
            c,
            "SELECT ta.track_id, ta.artist_id, ta.name, t.artwork_url
             FROM track_artists ta JOIN tracks t ON t.track_id = ta.track_id
             WHERE ta.position = 0 AND ta.track_id IN (SELECT value FROM json_each(?1))",
            [serde_json::to_string(&ids)?],
            |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?))),
        )?
        .into_iter()
        .collect();
        let mut places: HashMap<String, usize> = HashMap::new();
        let mut artists: Vec<Lead> = Vec::new();
        for s in songs {
            let Some((id, name, artwork_url)) = credits.get(&self.songs[s.song]) else {
                continue;
            };
            let id = id.as_deref().unwrap_or_default();
            let place = *places.entry(artist_key(name)).or_insert(artists.len());
            if place == artists.len() {
                let shown = RankedArtist {
                    id: id.to_owned(),
                    name: name.clone(),
                    artwork_url: artwork_url.clone(),
                    plays: s.plays,
                };
                artists.push(Lead { shown, best: s.plays, last: s.last });
                continue;
            }
            let a = &mut artists[place];
            let better = s.plays > a.best;
            if better {
                a.best = s.plays;
                a.shown.name.clone_from(name);
            }
            if !id.is_empty() && (better || a.shown.id.is_empty()) {
                a.shown.id = id.to_owned();
            }
            if better || a.shown.artwork_url.is_empty() {
                a.shown.artwork_url.clone_from(artwork_url);
            }
            a.shown.plays += s.plays;
            a.last = a.last.max(s.last);
        }
        let count = artists.len();
        artists.sort_by_key(|a| Reverse((a.shown.plays, a.last)));
        artists.truncate(TOP);
        Ok((count, artists.into_iter().map(|a| a.shown).collect()))
    }

    /// Minutes listened in each hour of the day, and the song played most in it.
    fn hours(
        &self,
        c: &Connection,
        listens: &[Listen],
    ) -> Result<(Vec<i64>, Vec<Option<RankedSong>>)> {
        let mut hour_of = hours_in_order();
        let mut ms = [0; 24];
        let mut plays: [HashMap<usize, (u32, usize)>; 24] = Default::default();
        for l in listens {
            let hour = hour_of(l.at);
            ms[hour] += l.ms;
            if l.counts {
                let place = plays[hour].len();
                plays[hour].entry(l.song).or_insert((0, place)).0 += 1;
            }
        }
        // The song played first in the hour wins a tie.
        let top = |songs: &HashMap<usize, (u32, usize)>| {
            let best = songs.iter().max_by_key(|(_, (plays, place))| (*plays, Reverse(*place)));
            best.map(|(song, (plays, _))| (*song, *plays))
        };
        let tops: Vec<_> = plays.iter().map(top).collect();
        let songs = tracks_by_id(c, tops.iter().flatten().map(|(song, _)| &self.songs[*song]))?;
        let shown = tops.into_iter().map(|top| {
            let (song, plays) = top?;
            Some(RankedSong { track: songs.get(&self.songs[song])?.clone(), plays })
        });
        Ok((ms.map(minutes).to_vec(), shown.collect()))
    }

    /// Minutes listened on each day from `start` to `end`. Days under a minute are left out.
    fn calendar(&self, start: NaiveDate, end: NaiveDate) -> Calendar {
        let mut day_of = days_in_order();
        let mut heard: BTreeMap<NaiveDate, i64> = BTreeMap::new();
        for l in self.between((day_start(start), day_start(after(end)))) {
            *heard.entry(day_of(l.at)).or_default() += l.ms;
        }
        let shown = heard.into_iter().filter(|(_, ms)| *ms >= 60_000);
        Calendar {
            start: start.to_string(),
            end: end.to_string(),
            minutes: shown.map(|(day, ms)| (day.to_string(), minutes(ms))).collect(),
        }
    }

    /// Every year with a listen, the newest first, and the runs of days in a row with a play.
    fn history(&self, today: NaiveDate) -> (Vec<i32>, Streak) {
        let mut day_of = days_in_order();
        let mut years = BTreeSet::new();
        let mut played: Vec<NaiveDate> = Vec::new();
        for l in &self.list {
            let day = day_of(l.at);
            years.insert(day.year());
            if l.counts && played.last() != Some(&day) {
                played.push(day);
            }
        }
        (years.into_iter().rev().collect(), streaks(&played, today))
    }

    /// Liked songs unplayed since `before`, the most played first, then the longest liked.
    fn forgotten(&self, c: &Connection, songs: &[Counted], before: i64) -> Result<Vec<RankedSong>> {
        let plays: HashMap<_, _> =
            songs.iter().map(|s| (&self.songs[s.song], (s.plays, s.last))).collect();
        let sql = "SELECT track_id, at FROM feedback WHERE kind = 'like' AND at < ?1";
        let liked: Vec<(TrackId, i64)> = all(c, sql, [before], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let unplayed = liked.into_iter().filter_map(|(id, at)| {
            let (plays, last) = plays.get(&id).copied().unwrap_or_default();
            (last < before).then_some((id, plays, at))
        });
        let mut unplayed: Vec<_> = unplayed.collect();
        unplayed.sort_by_key(|(_, plays, at)| (Reverse(*plays), *at));
        unplayed.truncate(FORGOTTEN);
        ranked(c, &unplayed.into_iter().map(|(id, plays, _)| (id, plays)).collect::<Vec<_>>())
    }
}

/// One song's counted plays.
struct Counted {
    song: usize,
    plays: u32,
    first: i64,
    last: i64,
}

/// The `limit` songs with the most plays, the latest played first among equals.
fn most_played(songs: &[Counted], limit: usize) -> Vec<&Counted> {
    let mut songs: Vec<_> = songs.iter().collect();
    songs.sort_by_key(|s| Reverse((s.plays, s.last)));
    songs.truncate(limit);
    songs
}

fn ranked(c: &Connection, songs: &[(TrackId, u32)]) -> Result<Vec<RankedSong>> {
    let found = tracks_by_id(c, songs.iter().map(|(id, _)| id))?;
    let song = |(id, plays): &(TrackId, u32)| {
        Some(RankedSong { track: found.get(id)?.clone(), plays: *plays })
    };
    Ok(songs.iter().filter_map(song).collect())
}

fn minutes(ms: i64) -> i64 {
    (ms + 30_000) / 60_000
}

fn heard(listens: &[Listen]) -> i64 {
    minutes(listens.iter().map(|l| l.ms).sum())
}

/// The runs of days in a row. `days` are the days with a play, oldest first. The last run is still
/// going when it reaches today, or yesterday while today has none yet.
fn streaks(days: &[NaiveDate], today: NaiveDate) -> Streak {
    let mut best = 0;
    let mut run = 0;
    let mut last: Option<NaiveDate> = None;
    for day in days {
        run = if last.is_some_and(|last| after(last) == *day) { run + 1 } else { 1 };
        best = best.max(run);
        last = Some(*day);
    }
    let alive = last.is_some_and(|last| (today - last).num_days() <= 1);
    Streak { current: if alive { run } else { 0 }, best }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    range: StatsRange,
    /// Every year with plays, newest first.
    years: Vec<i32>,
    minutes: i64,
    plays: u32,
    songs: usize,
    /// Songs whose first play falls in the range.
    new_songs: usize,
    artists: usize,
    top_songs: Vec<RankedSong>,
    top_artists: Vec<RankedArtist>,
    /// Minutes listened in each hour of the day: 24 values, midnight first.
    by_hour: Vec<i64>,
    /// The most played song in each hour, or null for an hour with no plays.
    top_by_hour: Vec<Option<RankedSong>>,
    calendar: Calendar,
    /// Over every play, whatever the range.
    streak: Streak,
    /// The most played songs of the last 30 days.
    on_repeat: Vec<RankedSong>,
    /// Liked songs not played for 90 days, the most played before first.
    forgotten: Vec<RankedSong>,
}

pub fn stats(c: &Connection, range: StatsRange, now: i64) -> Result<Stats> {
    let listens = Listens::read(c)?;
    let ever = listens.count(&listens.list);
    let span = range.span(now);
    let window = listens.between(span);
    let songs = listens.count(window);
    let mut first = vec![0; listens.songs.len()];
    ever.iter().for_each(|s| first[s.song] = s.first);
    let (artists, top_artists) = listens.top_artists(c, &songs)?;
    let (by_hour, top_by_hour) = listens.hours(c, window)?;
    let (start, end) = range.days(now);
    let (years, streak) = listens.history(local(now).date());
    let lately = listens.count(listens.between((now - ON_REPEAT_DAYS * DAY_MS, i64::MAX)));
    Ok(Stats {
        range,
        years,
        minutes: heard(window),
        plays: songs.iter().map(|s| s.plays).sum(),
        songs: songs.len(),
        new_songs: songs.iter().filter(|s| first[s.song] >= span.0).count(),
        artists,
        top_songs: listens.top_songs(c, &songs, TOP)?,
        top_artists,
        by_hour,
        top_by_hour,
        calendar: listens.calendar(start, end),
        streak,
        on_repeat: listens.top_songs(c, &lately, ON_REPEAT)?,
        forgotten: listens.forgotten(c, &ever, now - FORGOTTEN_DAYS * DAY_MS)?,
    })
}

/// One day of the heatmap: every song played that day, the most played first.
#[derive(Debug, PartialEq, Serialize)]
pub struct DayStats {
    day: String,
    minutes: i64,
    plays: u32,
    songs: Vec<RankedSong>,
}

/// A day from the address, "YYYY-MM-DD".
pub fn parse_day(raw: &str) -> Option<NaiveDate> {
    let day = NaiveDate::parse_from_str(raw, "%Y-%m-%d").ok()?;
    (day.to_string() == raw).then_some(day)
}

pub fn day_stats(c: &Connection, day: NaiveDate) -> Result<DayStats> {
    let listens = Listens::read(c)?;
    let window = listens.between((day_start(day), day_start(after(day))));
    let songs = listens.count(window);
    Ok(DayStats {
        day: day.to_string(),
        minutes: heard(window),
        plays: songs.iter().map(|s| s.plays).sum(),
        songs: listens.top_songs(c, &songs, DAY_SONGS)?,
    })
}

/// Home's artists: the most played first, then the ones picked on the "Artists you like" screen. A
/// picked artist's own photo beats the song cover a played artist would otherwise show.
pub fn favourite_artists(c: &Connection, picked: Vec<ArtistSummary>) -> Result<Vec<ArtistSummary>> {
    let listens = Listens::read(c)?;
    let (_, top) = listens.top_artists(c, &listens.count(&listens.list))?;
    let photo = |id: &str| {
        let known = picked.iter().find(|a| a.id == id).map(|a| a.artwork_url.clone());
        known.filter(|url| !url.is_empty())
    };
    let played: Vec<_> = top
        .into_iter()
        .filter(|a| !a.id.is_empty())
        .map(|a| ArtistSummary {
            artwork_url: photo(&a.id).unwrap_or(a.artwork_url),
            id: a.id,
            name: a.name,
        })
        .collect();
    let names: HashSet<_> = played.iter().map(|a| artist_key(&a.name)).collect();
    let rest = picked.iter().filter(|a| !names.contains(&artist_key(&a.name))).cloned();
    let mut ids = HashSet::new();
    let everyone = played.into_iter().chain(rest).filter(|a| ids.insert(a.id.clone()));
    Ok(everyone.take(FAVOURITE_ARTISTS).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use crate::library::{like, record_play};
    use crate::testing::{id, song};
    use crate::types::{PlayReport, Track};

    const HOUR: i64 = 3_600_000;

    fn day(text: &str) -> NaiveDate {
        parse_day(text).unwrap()
    }
    fn noon(text: &str) -> i64 {
        ms_at(day(text).and_hms_opt(12, 0, 0).unwrap())
    }

    struct Listener {
        db: Db,
        plays: usize,
    }
    impl Listener {
        fn new() -> Listener {
            Listener { db: Db::in_memory(), plays: 0 }
        }
        /// Hear `track` for `seconds` at `at`.
        fn hears(&mut self, track: &Track, at: i64, seconds: i64) {
            self.plays += 1;
            let report = PlayReport {
                track: track.clone(),
                played_at: at,
                ms_listened: seconds * 1000,
                position_ms: 0,
                ended: false,
            };
            self.db.write(|c| record_play(c, &format!("play-{:04}", self.plays), &report)).unwrap();
        }
        fn stats(&self, range: &str, now: i64) -> Stats {
            self.db.read(|c| stats(c, StatsRange::parse(range).unwrap(), now)).unwrap()
        }
    }
    fn titles(songs: &[RankedSong]) -> Vec<(&str, u32)> {
        songs.iter().map(|s| (s.track.title.as_str(), s.plays)).collect()
    }

    #[test]
    fn a_range_is_a_word_or_a_year() {
        assert_eq!(StatsRange::parse("2026"), Some(StatsRange::Year(2026)));
        for bad in ["", "26", "today", "20267", "-202"] {
            assert_eq!(StatsRange::parse(bad), None, "{bad}");
        }
        assert_eq!(
            serde_json::to_string(&[StatsRange::Year(2026), StatsRange::Week]).unwrap(),
            "[2026,\"week\"]"
        );
        for bad in ["2026-02-30", "2026-2-3", "2026-02-03x", "today"] {
            assert_eq!(parse_day(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_range_totals_its_own_plays_and_a_skip_is_no_play() {
        let mut me = Listener::new();
        let now = noon("2026-06-15");
        me.hears(&song(1, "A"), noon("2025-06-14"), 120);
        me.hears(&song(1, "A"), noon("2026-06-14"), 120);
        me.hears(&song(2, "B"), noon("2026-06-14") + HOUR, 60);
        me.hears(&song(3, "C"), noon("2026-06-14") + 2 * HOUR, 5);
        let week = me.stats("week", now);
        assert_eq!(
            (week.minutes, week.plays, week.songs, week.new_songs, week.artists),
            (3, 2, 2, 1, 2)
        );
        let last_year = me.stats("2025", now);
        assert_eq!((last_year.minutes, last_year.plays, last_year.new_songs), (2, 1, 1));
        assert_eq!(
            (last_year.calendar.start.as_str(), last_year.calendar.end.as_str()),
            ("2025-01-01", "2025-12-31")
        );
        assert_eq!(week.years, [2026, 2025]);
        assert_eq!(me.stats("all", now).plays, 3);
    }

    #[test]
    fn time_is_shown_by_hour_and_by_day() {
        let mut me = Listener::new();
        let now = noon("2026-06-15");
        me.hears(&song(1, "A"), noon("2026-06-14"), 60);
        me.hears(&song(2, "A"), noon("2026-06-14") + 60_000, 90);
        me.hears(&song(2, "A"), noon("2026-06-13") + HOUR, 40);
        let s = me.stats("month", now);
        assert_eq!((s.by_hour[12], s.by_hour[13], s.by_hour.iter().sum::<i64>()), (3, 1, 4));
        // Both songs were played once at noon: the first one played shows.
        assert_eq!(s.top_by_hour[12].as_ref().unwrap().track.id, id(1));
        assert_eq!(s.top_by_hour[14], None);
        let minutes: Vec<_> = s.calendar.minutes.iter().map(|(d, m)| (d.as_str(), *m)).collect();
        assert_eq!(minutes, [("2026-06-14", 3)]);
        let one = me.db.read(|c| day_stats(c, day("2026-06-14"))).unwrap();
        assert_eq!((one.minutes, one.plays), (3, 2));
        assert_eq!(titles(&one.songs), [("Mock Song 2", 1), ("Mock Song 1", 1)]);
    }

    #[test]
    fn a_streak_lasts_until_a_whole_day_is_missed() {
        let mut me = Listener::new();
        for d in ["2026-06-01", "2026-06-02", "2026-06-03", "2026-06-08", "2026-06-09"] {
            me.hears(&song(1, "A"), noon(d), 60);
        }
        let streak = |d| me.stats("week", noon(d)).streak;
        assert_eq!(streak("2026-06-10"), Streak { current: 2, best: 3 });
        assert_eq!(streak("2026-06-11"), Streak { current: 0, best: 3 });
    }

    #[test]
    fn forgotten_songs_were_liked_and_then_left_for_90_days() {
        let mut me = Listener::new();
        let now = noon("2026-06-15");
        let old = now - 120 * DAY_MS;
        for n in 1..=4 {
            let at = if n == 4 { now } else { old - n as i64 };
            me.db.write(|c| like(c, &song(n, "A"), Some(at))).unwrap();
        }
        me.hears(&song(1, "A"), old, 60);
        me.hears(&song(2, "A"), now - HOUR, 60);
        let s = me.stats("week", now);
        assert_eq!(titles(&s.forgotten), [("Mock Song 1", 1), ("Mock Song 3", 0)]);
        assert_eq!(titles(&s.on_repeat), [("Mock Song 2", 1)]);
    }

    #[test]
    fn an_artist_shows_as_their_most_played_song_has_them() {
        let mut me = Listener::new();
        let now = noon("2026-06-15");
        let (first, mut second) = (song(1, "mock artist"), song(2, "Mock Artist"));
        second.artists[0].id = String::new();
        me.hears(&first, now - 9 * HOUR, 60);
        me.hears(&second, now - 8 * HOUR, 60);
        me.hears(&second, now - 7 * HOUR, 60);
        me.hears(&song(3, "Other"), now - 6 * HOUR, 60);
        let s = me.stats("week", now);
        let shown = &s.top_artists[0];
        assert_eq!(
            (shown.name.as_str(), shown.id.as_str(), shown.plays),
            ("Mock Artist", "UCmock artist", 3)
        );
        assert_eq!(shown.artwork_url, second.artwork_url);
        let pick = |id: &str, name: &str| ArtistSummary {
            id: id.into(),
            name: name.into(),
            artwork_url: format!("{id}.jpg"),
        };
        let picked =
            vec![pick("UCOther", "Other"), pick("UCNew", "New"), pick("UCx", "MOCK ARTIST")];
        let home = me.db.read(|c| favourite_artists(c, picked)).unwrap();
        let home: Vec<_> = home.iter().map(|a| (a.name.as_str(), a.artwork_url.as_str())).collect();
        assert_eq!(
            home,
            [
                ("Mock Artist", second.artwork_url.as_str()),
                ("Other", "UCOther.jpg"),
                ("New", "UCNew.jpg")
            ]
        );
    }
}
