use std::collections::HashMap;

use super::*;
use crate::mixer::tests::{music, song as tape};

/// A player that plays as time passes. Songs last as long as `Player::lengths` says.
#[derive(Default)]
struct FakeDeck {
    url: Option<String>,
    length: Option<f64>,
    position: f64,
    on: bool,
    volume: f64,
    broken: bool,
    lengths: HashMap<String, f64>,
    loads: usize,
}

impl Deck for FakeDeck {
    fn load(&mut self, url: &str, from_s: f64) {
        self.length = self.lengths.get(url).copied();
        (self.url, self.position, self.on) = (Some(url.into()), from_s, false);
        (self.broken, self.loads) = (self.length.is_none(), self.loads + 1);
    }
    fn unload(&mut self) {
        (self.url, self.length, self.position, self.on) = (None, None, 0.0, false);
    }
    fn play(&mut self) {
        self.on = true;
    }
    fn pause(&mut self) {
        self.on = false;
    }
    fn seek(&mut self, seconds: f64) {
        self.position = seconds;
    }
    fn set_volume(&mut self, volume: f64) {
        self.volume = volume;
    }
    fn status(&mut self) -> Status {
        let phase = match () {
            () if self.broken => Phase::Failed,
            () if self.on => Phase::Playing,
            () => Phase::Paused,
        };
        Status { phase, position: self.position, duration: self.length }
    }
}

struct Player {
    engine: Engine<FakeDeck>,
    now: f64,
    seq: u64,
    events: Vec<Event>,
    /// What the mixer plays.
    sound: f32,
}

fn song(id: &str) -> Song {
    Song {
        id: id.into(),
        url: format!("/{id}"),
        title: format!("Mock {id}"),
        artist: "Mock Artist".into(),
        album: String::new(),
        artwork_url: String::new(),
        gain: 1.0,
    }
}

impl Player {
    fn with(songs: &[(&str, f64)]) -> Player {
        let deck = || FakeDeck {
            lengths: songs.iter().map(|(id, length)| (format!("/{id}"), *length)).collect(),
            ..FakeDeck::default()
        };
        let engine = Engine::new([deck(), deck()]);
        Player { engine, now: 1_000_000.0, seq: 0, events: vec![], sound: 0.0 }
    }

    fn tell(&mut self, command: Command) {
        self.seq += 1;
        self.engine.handle(Message { seq: self.seq, command }, self.now);
        self.events.extend(self.engine.events(self.now));
    }

    fn start(&mut self, song: Song) {
        self.tell(Command::Load { song, from_s: 0.0 });
        self.tell(Command::Play);
    }

    fn settings(&mut self, crossfade_s: f64, sleep: Sleep) {
        self.tell(Command::Settings { volume: 1.0, crossfade_s, sleep });
    }

    /// Let time pass, a tenth of a second at a time.
    fn wait(&mut self, seconds: f64) {
        for _ in 0..(seconds * 10.0).round() as usize {
            self.now += 100.0;
            for deck in &mut self.engine.decks {
                if let (true, Some(length)) = (deck.on, deck.length) {
                    deck.position = (deck.position + 0.1).min(length);
                    deck.on = deck.position < length;
                }
            }
            if self.engine.karaoke_sounds() {
                let (mut left, mut right) = ([0.0; 4_410], [0.0; 4_410]);
                self.engine.mix().render(&mut left, &mut right);
                self.sound = left[4_409];
            }
            if self.engine.busy() {
                self.engine.tick(self.now);
            }
            self.events.extend(self.engine.events(self.now));
        }
    }

    fn state(&mut self) -> State {
        self.engine.state()
    }

    fn on(&mut self) -> (Option<String>, bool) {
        let state = self.state();
        (state.id, state.playing)
    }

    fn heard(&self) -> Vec<&Event> {
        self.events.iter().filter(|e| !matches!(e, Event::State(_))).collect()
    }

    fn volumes(&self) -> (f64, f64) {
        let now = self.engine.now;
        (self.engine.decks[now].volume, self.engine.decks[1 - now].volume)
    }
}

fn ended(next: Option<&str>) -> Event {
    Event::Ended { next: next.map(str::to_owned) }
}

#[test]
fn the_next_song_follows_by_itself() {
    let mut p = Player::with(&[("a", 60.0), ("b", 60.0)]);
    p.start(song("a"));
    p.tell(Command::Next { song: Some(song("b")) });
    p.wait(59.5);
    assert_eq!(p.on(), (Some("a".into()), true));
    assert!(p.engine.songs[1].is_some(), "loaded ahead");
    p.wait(1.0);
    assert_eq!(p.on(), (Some("b".into()), true));
    assert_eq!(p.heard(), [&ended(Some("b"))]);
    assert_eq!(p.engine.decks[0].url, None, "the last song is gone");
    // Nothing else follows: it stops, and plays again from its start.
    p.wait(60.0);
    assert_eq!(p.on(), (Some("b".into()), false));
    assert_eq!(p.heard().last(), Some(&&ended(None)));
    p.tell(Command::Play);
    p.wait(0.5);
    assert!(p.state().playing && p.state().position < 1.0);
}

#[test]
fn a_song_on_repeat_follows_itself() {
    let mut p = Player::with(&[("a", 30.0)]);
    p.start(song("a"));
    p.tell(Command::Next { song: Some(song("a")) });
    p.wait(31.0);
    assert_eq!(p.on(), (Some("a".into()), true));
    assert!(p.state().position < 2.0);
    assert_eq!(p.heard(), [&ended(Some("a"))]);
}

#[test]
fn songs_fade_into_each_other() {
    let mut p = Player::with(&[("a", 60.0), ("b", 60.0)]);
    p.settings(6.0, Sleep::Off);
    p.start(song("a"));
    p.tell(Command::Next { song: Some(song("b")) });
    p.wait(57.0);
    assert_eq!(p.on(), (Some("b".into()), true));
    let (new, old) = p.volumes();
    assert!((new * new + old * old - 1.0).abs() < 0.01, "{new} {old}");
    assert!((new - old).abs() < 0.1, "halfway: {new} {old}");
    p.wait(4.0);
    assert_eq!(p.volumes().0, 1.0);
    assert_eq!(p.engine.decks[0].url, None);
}

#[test]
fn skipping_to_a_loaded_song_uses_it() {
    let mut p = Player::with(&[("a", 60.0), ("b", 60.0)]);
    p.start(song("a"));
    p.tell(Command::Next { song: Some(song("b")) });
    p.wait(45.0);
    p.start(song("b"));
    assert_eq!((p.engine.now, p.engine.decks[1].loads), (1, 1));
    assert!(!p.engine.decks[0].on);
    p.wait(1.0);
    assert_eq!(p.on(), (Some("b".into()), true));
    assert!(p.heard().is_empty());
}

#[test]
fn a_song_that_fails_gets_one_more_try() {
    let mut p = Player::with(&[("a", 60.0)]);
    p.start(song("a"));
    p.wait(20.0);
    p.engine.decks[0].broken = true;
    p.wait(1.0);
    assert!(p.state().playing && p.state().position >= 19.0, "{:?}", p.state());
    // A song that never loads is given up.
    p.start(song("gone"));
    p.wait(2.0);
    let state = p.state();
    assert_eq!((state.failed, state.playing), (true, false));
    assert_eq!(p.engine.decks[0].loads, 4);
}

#[test]
fn a_call_pauses_and_the_song_goes_on_after_it() {
    let mut p = Player::with(&[("a", 60.0)]);
    p.start(song("a"));
    p.wait(5.0);
    // iOS may stop the player first and say why after.
    p.engine.decks[0].on = false;
    p.wait(0.2);
    assert!(!p.state().playing);
    p.engine.interrupted(p.now);
    p.engine.interruption_over(true);
    assert!(p.state().playing);
    p.engine.interrupted(p.now);
    p.engine.interruption_over(false);
    assert!(!p.state().playing);
    // A song the user paused stays paused.
    p.tell(Command::Pause);
    p.engine.interrupted(p.now);
    p.engine.interruption_over(true);
    assert!(!p.state().playing);
}

#[test]
fn unplugged_headphones_pause_for_good() {
    let mut p = Player::with(&[("a", 60.0)]);
    p.start(song("a"));
    p.wait(5.0);
    p.engine.decks[0].on = false;
    p.wait(10.0);
    assert!(!p.state().playing);
    p.engine.interrupted(p.now);
    p.engine.interruption_over(true);
    assert!(!p.state().playing);
}

#[test]
fn the_sleep_timer_fades_out_and_pauses() {
    let mut p = Player::with(&[("a", 600.0), ("b", 60.0)]);
    p.start(song("a"));
    p.settings(0.0, Sleep::At { at: p.now + 60_000.0 });
    p.wait(55.0);
    assert!((p.volumes().0 - 0.5).abs() < 0.02, "{:?}", p.volumes());
    p.wait(6.0);
    assert!(!p.state().playing);
    assert_eq!(p.heard(), [&Event::Slept]);
    p.tell(Command::Play);
    assert_eq!(p.volumes().0, 1.0);
}

#[test]
fn sleep_at_the_end_of_the_song_starts_no_other() {
    let mut p = Player::with(&[("a", 30.0), ("b", 60.0)]);
    p.start(song("a"));
    p.tell(Command::Next { song: Some(song("b")) });
    p.settings(5.0, Sleep::EndOfSong);
    p.wait(40.0);
    assert_eq!(p.on(), (Some("a".into()), false));
    assert_eq!(p.heard(), [&Event::Slept]);
}

#[test]
fn volume_follows_the_song_and_the_settings() {
    let mut p = Player::with(&[("a", 60.0)]);
    p.start(Song { gain: 1.4, ..song("a") });
    assert_eq!(p.volumes().0, 1.0);
    p.tell(Command::Gain { id: "a".into(), gain: 0.5 });
    p.tell(Command::Settings { volume: 0.5, crossfade_s: 0.0, sleep: Sleep::Off });
    assert_eq!(p.volumes().0, 0.25);
}

#[test]
fn the_page_hears_of_every_command_and_of_the_time() {
    let mut p = Player::with(&[("a", 60.0)]);
    p.start(song("a"));
    let Some(Event::State(state)) = p.events.last() else { panic!("{:?}", p.events) };
    assert_eq!((state.seq, state.playing), (2, true));
    p.events.clear();
    p.wait(5.0);
    assert!((5..=6).contains(&p.events.len()), "{}", p.events.len());
    p.tell(Command::Seek { seconds: 30.0 });
    let Some(Event::State(state)) = p.events.last() else { panic!("{:?}", p.events) };
    assert_eq!((state.seq, state.position), (3, 30.0));
}

/// What the page writes and reads (apps/ui/src/player/iosOutput.ts).
#[test]
fn the_page_and_the_player_speak_the_same_language() {
    let read = |command: &str| {
        let message = format!(r#"{{"seq":7,"command":{command}}}"#);
        serde_json::from_str::<Message>(&message).unwrap().command
    };
    let json = r#"{"id":"a","url":"/a","title":"Mock a","artist":"Mock Artist","album":"","artworkUrl":"","gain":1}"#;
    assert_eq!(
        read(&format!(r#"{{"type":"load","song":{json},"fromS":1.5}}"#)),
        Command::Load { song: song("a"), from_s: 1.5 }
    );
    assert_eq!(read(r#"{"type":"next","song":null}"#), Command::Next { song: None });
    assert_eq!(read(r#"{"type":"play"}"#), Command::Play);
    let settings = |sleep| Command::Settings { volume: 1.0, crossfade_s: 4.0, sleep };
    let written =
        |sleep: &str| format!(r#"{{"type":"settings","volume":1,"crossfadeS":4,"sleep":{sleep}}}"#);
    assert_eq!(
        read(&written(r#"{"kind":"at","at":5,"minutes":15}"#)),
        settings(Sleep::At { at: 5.0 })
    );
    assert_eq!(read(&written(r#"{"kind":"endOfSong"}"#)), settings(Sleep::EndOfSong));
    let write = |event| serde_json::to_string(&event).unwrap();
    assert_eq!(write(ended(Some("b"))), r#"{"type":"ended","next":"b"}"#);
    assert_eq!(write(Event::Skip { back: true }), r#"{"type":"skip","back":true}"#);
    assert_eq!(
        write(Event::State(State::default())),
        r#"{"type":"state","seq":0,"id":null,"playing":false,"waiting":false,"position":0.0,"duration":0.0,"failed":false}"#
    );
}

/// A song that plays with karaoke on, none of it made yet.
fn karaoke(crossfade_s: f64) -> Player {
    let mut p = Player::with(&[("a", 60.0), ("b", 60.0)]);
    p.settings(crossfade_s, Sleep::Off);
    p.start(song("a"));
    p.tell(Command::Next { song: Some(song("b")) });
    p.tell(Command::Karaoke { id: Some("a".into()), on: true, singer: 0.0 });
    p.engine.hear("a", Made::Tape(tape(60.0), 0), p.now);
    p
}

#[test]
fn karaoke_takes_over_once_the_singer_is_gone() {
    let mut p = karaoke(0.0);
    p.wait(1.0);
    assert_eq!((p.volumes().0, p.engine.karaoke_sounds()), (1.0, false));
    p.engine.hear("b", Made::Piece(music(0.0, 20.0)), p.now);
    p.wait(0.2);
    assert_eq!(p.volumes().0, 1.0, "another song's piece");
    p.engine.hear("a", Made::Piece(music(0.0, 20.0)), p.now);
    p.wait(0.5);
    assert_eq!((p.volumes().0, p.sound), (0.0, 0.25));
    // A jump to where nothing is made: the singer is back, and the mixer plays on.
    p.tell(Command::Seek { seconds: 40.0 });
    p.wait(0.5);
    assert_eq!((p.volumes().0, p.sound), (0.0, 1.0));
    p.tell(Command::Seek { seconds: 5.0 });
    p.wait(0.5);
    assert_eq!(p.sound, 0.25);
    // Paused, nothing is heard. Played again, it goes on without the singer.
    p.tell(Command::Pause);
    p.wait(0.2);
    assert!(!p.engine.karaoke_sounds() && !p.engine.busy());
    p.tell(Command::Play);
    p.wait(0.5);
    assert_eq!((p.volumes().0, p.sound), (0.0, 0.25));
    // Off: the singer is back.
    p.tell(Command::Karaoke { id: Some("a".into()), on: false, singer: 0.0 });
    p.wait(0.5);
    assert_eq!(p.sound, 1.0);
    p.tell(Command::Karaoke { id: None, on: false, singer: 0.0 });
    p.wait(0.2);
    assert_eq!((p.volumes().0, p.engine.karaoke_sounds()), (1.0, false));
}

#[test]
fn karaoke_lasts_to_the_end_of_its_song_and_no_longer() {
    for crossfade_s in [0.0, 6.0] {
        let mut p = karaoke(crossfade_s);
        p.engine.hear("a", Made::Piece(music(0.0, 60.0)), p.now);
        p.wait(1.0);
        p.tell(Command::Seek { seconds: 52.0 });
        p.wait(1.0);
        assert_eq!((p.volumes().0, p.sound), (0.0, 0.25));
        while p.on().0 == Some("a".into()) {
            p.wait(0.1);
        }
        // The page turns it off for the song that plays now.
        p.tell(Command::Karaoke { id: None, on: false, singer: 0.0 });
        if crossfade_s > 0.0 {
            p.wait(3.0);
            let middle = std::f64::consts::FRAC_1_SQRT_2;
            assert!((p.volumes().0 - middle).abs() < 0.05);
            assert!((f64::from(p.sound) / 0.25 - middle).abs() < 0.05, "it fades out as it was");
            assert_eq!(p.volumes().1, 0.0);
        }
        p.wait(4.0);
        assert_eq!((p.volumes().0, p.engine.karaoke_sounds()), (1.0, false));
        assert!(p.engine.karaoke.is_none());
    }
}

#[test]
fn karaoke_follows_the_volume() {
    let mut p = karaoke(0.0);
    p.engine.hear("a", Made::Piece(music(0.0, 60.0)), p.now);
    p.wait(0.5);
    p.tell(Command::Gain { id: "a".into(), gain: 0.5 });
    p.wait(0.5);
    assert_eq!((p.volumes().0, p.sound), (0.0, 0.125));
}
