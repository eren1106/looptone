//! What plays, and what follows it. Two decks, so that the next song is loaded before the current
//! one ends and the two can fade into each other. The page may be asleep while the screen is off, so
//! everything up to the start of the next song is decided here, without asking it.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

use crate::mixer::{Mixer, Piece, Tape};

/// Load the next song this long before it starts.
const PRELOAD_S: f64 = 20.0;
/// With no crossfade the next song starts this long before the current one ends: a gap is heard, a
/// little overlap with a song's last, quiet moment is not. A little over the time between two ticks.
const LEAD_S: f64 = 0.12;
/// The sleep timer fades the sound out over this long before it pauses.
const SLEEP_FADE_S: f64 = 10.0;
/// "End of song" pauses this long before the end, so that the song stays the one that is loaded.
const SLEEP_LEAD_S: f64 = 0.5;
/// A song that fails is tried once more after this long.
const RETRY_MS: f64 = 700.0;
/// After playing this long, a song that fails gets a new try.
const STEADY_S: f64 = 5.0;
/// The page hears where the song is this often.
const REPORT_MS: f64 = 1000.0;
/// iOS pauses the player a moment before or after it says that a call came in.
const SAME_MOMENT_MS: f64 = 2000.0;

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    pub id: String,
    pub url: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub artwork_url: String,
    /// Evens out the volume between songs. At most 1: Apple's player can't play louder than the file.
    pub gain: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Sleep {
    Off,
    /// Milliseconds since 1970.
    At {
        at: f64,
    },
    EndOfSong,
}

/// What the page asks for.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Command {
    /// Make this the song that plays. It waits for Play.
    Load {
        song: Song,
        from_s: f64,
    },
    Play,
    Pause,
    Seek {
        seconds: f64,
    },
    /// The song that follows the one that plays, if any.
    Next {
        song: Option<Song>,
    },
    Gain {
        id: String,
        gain: f64,
    },
    /// The singer is taken out of song `id`, or of none. `singer` is how much of them to leave in.
    /// Off, the song goes on as it is, ready to go on without them.
    Karaoke {
        id: Option<String>,
        on: bool,
        singer: f64,
    },
    Settings {
        volume: f64,
        crossfade_s: f64,
        sleep: Sleep,
    },
}

/// `seq` counts the page's commands. Every state says which one it already knows of, so that the
/// page can ignore one from before.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Message {
    pub seq: u64,
    pub command: Command,
}

/// What the page is told.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    State(State),
    /// The song played to its end. `next` is the song that plays now, if one followed by itself.
    Ended {
        next: Option<String>,
    },
    /// The sleep timer paused the song.
    Slept,
    /// The lock screen or the headphones asked for the next or the previous song.
    Skip {
        back: bool,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct State {
    pub seq: u64,
    pub id: Option<String>,
    pub playing: bool,
    /// Asked to play, but the sound isn't there yet.
    pub waiting: bool,
    pub position: f64,
    /// 0 until it is known.
    pub duration: f64,
    pub failed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Phase {
    /// The start of the file is still on its way.
    Loading,
    Paused,
    /// Ran out of sound in the middle of the song.
    Waiting,
    Playing,
    Failed,
}

#[derive(Clone, Copy, Debug)]
pub struct Status {
    pub phase: Phase,
    pub position: f64,
    pub duration: Option<f64>,
}

/// One player with one song in it. Loading stops what it played. `play` and `seek` work before the
/// song is there, and take effect once it is.
pub trait Deck {
    fn load(&mut self, url: &str, from_s: f64);
    fn unload(&mut self);
    fn play(&mut self);
    fn pause(&mut self);
    fn seek(&mut self, seconds: f64);
    fn set_volume(&mut self, volume: f64);
    fn status(&mut self) -> Status;
}

/// What the page made of a song for karaoke.
pub enum Made {
    /// The song, or the part of it that is here so far. `shift`: see [`Mixer::load`].
    Tape(Tape, isize),
    /// More of it without its singer.
    Piece(Piece),
}

/// The song whose singer is taken out. Its deck plays on unheard, for the song's time and its end.
struct Karaoke {
    id: String,
    on: bool,
    singer: f64,
    /// The mixer plays it, not its deck.
    heard: bool,
    deck: usize,
    /// The page is done with it, and it still fades out.
    leaving: bool,
}

/// The other deck plays out its song, for `len_ms` from `at`.
#[derive(Clone, Copy)]
struct Fade {
    at: f64,
    len_ms: f64,
    /// False when the songs only meet, with no crossfade.
    audible: bool,
}

pub struct Engine<D> {
    decks: [D; 2],
    songs: [Option<Song>; 2],
    now: usize,
    next: Option<Song>,
    playing: bool,
    /// The song is over and nothing followed: playing it again starts it over.
    finished: bool,
    failed: bool,
    fade: Option<Fade>,
    karaoke: Option<Karaoke>,
    mixer: Arc<Mutex<Mixer>>,
    volume: f64,
    crossfade_s: f64,
    sleep: Sleep,
    /// Where the song was when it last failed and is tried again, and when that is due.
    retry: Option<(f64, f64)>,
    /// The second from which a failure gets another try. None while it has one left.
    steady_from: Option<f64>,
    /// When iOS paused the song by itself.
    paused_by_ios: Option<f64>,
    resume_after_call: bool,
    seq: u64,
    events: Vec<Event>,
    told: State,
    told_at: f64,
}

impl<D: Deck> Engine<D> {
    pub fn new(decks: [D; 2]) -> Engine<D> {
        Engine {
            decks,
            songs: [None, None],
            now: 0,
            next: None,
            playing: false,
            finished: false,
            failed: false,
            fade: None,
            karaoke: None,
            mixer: Arc::default(),
            volume: 1.0,
            crossfade_s: 0.0,
            sleep: Sleep::Off,
            retry: None,
            steady_from: None,
            paused_by_ios: None,
            resume_after_call: false,
            seq: 0,
            events: vec![],
            told: State::default(),
            told_at: 0.0,
        }
    }

    pub fn song(&self) -> Option<&Song> {
        self.songs[self.now].as_ref()
    }

    pub fn playing(&self) -> bool {
        self.playing
    }

    /// Whether `tick` has anything to do.
    pub fn busy(&self) -> bool {
        self.playing || self.fade.is_some() || self.karaoke_sounds()
    }

    /// Plays karaoke's sound. Whoever fills the speakers' buffers asks it for more.
    pub fn mixer(&self) -> Arc<Mutex<Mixer>> {
        self.mixer.clone()
    }

    fn mix(&self) -> MutexGuard<'_, Mixer> {
        self.mixer.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The mixer has something to play, or to fade out.
    pub fn karaoke_sounds(&self) -> bool {
        !self.mix().silent()
    }

    /// What the page has to be told since the last time. `now` is the time in milliseconds.
    pub fn events(&mut self, now: f64) -> Vec<Event> {
        let state = self.state();
        let same = State { position: self.told.position, ..state.clone() } == self.told;
        if !same || (self.playing && now - self.told_at >= REPORT_MS) {
            self.told = state.clone();
            self.told_at = now;
            self.events.push(Event::State(state));
        }
        std::mem::take(&mut self.events)
    }

    pub fn state(&mut self) -> State {
        let status = self.decks[self.now].status();
        let duration = status.duration;
        State {
            seq: self.seq,
            id: self.song().map(|song| song.id.clone()),
            playing: self.playing,
            waiting: self.playing && status.phase != Phase::Playing,
            position: duration.map_or(status.position, |d| status.position.min(d)),
            duration: duration.unwrap_or(0.0),
            failed: self.failed,
        }
    }

    pub fn handle(&mut self, message: Message, now: f64) {
        self.seq = message.seq;
        match message.command {
            Command::Load { song, from_s } => self.load(song, from_s),
            Command::Play => self.play(),
            Command::Pause => self.pause(),
            Command::Seek { seconds } => self.seek(seconds),
            Command::Next { song } => self.next = song,
            Command::Gain { id, gain } => {
                let next = self.next.iter_mut();
                let songs = self.songs.iter_mut().flatten().chain(next);
                songs.filter(|song| song.id == id).for_each(|song| song.gain = gain);
            }
            Command::Karaoke { id: Some(id), on, singer } => {
                match &mut self.karaoke {
                    Some(same) if same.id == id => (same.on, same.singer) = (on, singer),
                    _ => {
                        self.end_karaoke();
                        let deck = self.now;
                        self.karaoke =
                            Some(Karaoke { id, on, singer, heard: false, deck, leaving: false });
                    }
                };
            }
            Command::Karaoke { id: None, .. } => match &mut self.karaoke {
                // The song fades into the next one: it stays without its singer to its end.
                Some(song) if self.fade.is_some() && song.deck != self.now => song.leaving = true,
                _ => self.end_karaoke(),
            },
            Command::Settings { volume, crossfade_s, sleep } => {
                (self.volume, self.crossfade_s, self.sleep) = (volume, crossfade_s, sleep);
            }
        }
        self.follow_karaoke();
        self.apply_volume(now);
    }

    /// The page made more of song `id` for karaoke.
    pub fn hear(&mut self, id: &str, made: Made, now: f64) {
        if !self.karaoke.as_ref().is_some_and(|song| song.id == id) {
            return;
        }
        match made {
            Made::Tape(tape, shift) => self.mix().load(tape, shift),
            Made::Piece(piece) => self.mix().add(piece),
        }
        self.follow_karaoke();
        self.apply_volume(now);
    }

    /// The song plays from its deck again.
    pub fn end_karaoke(&mut self) {
        if self.karaoke.take().is_some() {
            self.mix().clear();
        }
    }

    /// Nothing plays what the mixer makes: the same, with no fade to wait for.
    pub fn karaoke_broke(&mut self, now: f64) {
        self.karaoke = None;
        *self.mix() = Mixer::default();
        self.apply_volume(now);
    }

    /// Keep the mixer where the song is, and let it be heard once it can take over.
    fn follow_karaoke(&mut self) {
        let Some(mut song) = self.karaoke.take() else {
            return;
        };
        let has = |i: &usize| self.songs[*i].as_ref().is_some_and(|it| it.id == song.id);
        let Some(deck) = [self.now, 1 - self.now].into_iter().find(has) else {
            // Its song is not loaded: the page's next command says what becomes of it.
            song.heard = false;
            self.mix().pause();
            self.karaoke = Some(song);
            return;
        };
        song.deck = deck;
        let status = self.decks[deck].status();
        let used = {
            let mut mixer = self.mix();
            // From then on the mixer plays the song by itself, with its singer wherever they are not
            // taken out yet.
            song.heard = mixer.has(status.position)
                && (song.heard || (song.on && mixer.covers(status.position)));
            if !song.leaving {
                mixer.set_singer(if song.on { song.singer } else { 1.0 });
            }
            if song.heard && status.phase == Phase::Playing {
                mixer.play(status.position);
            } else if !mixer.silent() {
                mixer.pause();
            }
            mixer.tidy()
        };
        drop(used);
        self.karaoke = Some(song);
    }

    fn load(&mut self, song: Song, from_s: f64) {
        self.end_fade();
        self.decks[self.now].pause();
        // The next song may be loaded already, as when the user skips to it.
        let other = 1 - self.now;
        let is_there = |it: &Option<Song>| it.as_ref().is_some_and(|it| it.id == song.id);
        if is_there(&self.songs[other])
            && !is_there(&self.songs[self.now])
            && self.decks[other].status().phase != Phase::Failed
        {
            self.now = other;
            self.decks[other].seek(from_s);
        } else {
            self.decks[self.now].load(&song.url, from_s);
        }
        self.songs[self.now] = Some(song);
        self.playing = false;
        self.fresh();
    }

    /// A song that just became the one that plays has nothing behind it yet.
    fn fresh(&mut self) {
        self.finished = false;
        self.failed = false;
        self.retry = None;
        self.steady_from = None;
        self.paused_by_ios = None;
        self.resume_after_call = false;
    }

    pub fn play(&mut self) {
        let Some(song) = self.songs[self.now].clone() else {
            return;
        };
        if self.failed {
            self.decks[self.now].load(&song.url, 0.0);
        } else if self.finished {
            self.decks[self.now].seek(0.0);
        }
        self.fresh();
        self.playing = true;
        self.decks[self.now].play();
    }

    pub fn pause(&mut self) {
        self.end_fade();
        self.playing = false;
        self.retry = None;
        self.paused_by_ios = None;
        self.resume_after_call = false;
        self.decks[self.now].pause();
    }

    pub fn seek(&mut self, seconds: f64) {
        self.end_fade();
        self.finished = false;
        self.decks[self.now].seek(seconds.max(0.0));
        // The other deck may hold the next song already, which stays.
    }

    /// The lock screen's or the headphones' next and previous. The page keeps the queue.
    pub fn skip(&mut self, back: bool) {
        self.events.push(Event::Skip { back });
    }

    /// A call, an alarm or another app took the sound.
    pub fn interrupted(&mut self, now: f64) {
        let just_paused = self.paused_by_ios.is_some_and(|at| now - at < SAME_MOMENT_MS);
        let was_playing = self.playing || just_paused;
        self.pause();
        self.resume_after_call = was_playing;
    }

    pub fn interruption_over(&mut self, may_resume: bool) {
        if self.resume_after_call && may_resume {
            self.play();
        }
        self.resume_after_call = false;
    }

    /// Called about ten times a second while `busy`.
    pub fn tick(&mut self, now: f64) {
        if self.fade.is_some_and(|fade| now >= fade.at + fade.len_ms) {
            self.end_fade();
        }
        if self.playing {
            self.follow(now);
        }
        self.follow_karaoke();
        self.apply_volume(now);
    }

    fn follow(&mut self, now: f64) {
        if let Some((due, from_s)) = self.retry {
            if now >= due {
                self.retry = None;
                let url = self.song().map(|song| song.url.clone()).unwrap_or_default();
                self.decks[self.now].load(&url, from_s);
                self.decks[self.now].play();
            }
            return;
        }
        let status = self.decks[self.now].status();
        let length = status.duration;
        let left = length.map(|length| length - status.position);
        match status.phase {
            Phase::Failed if self.steady_from.is_none() => {
                self.steady_from = Some(status.position + STEADY_S);
                self.retry = Some((now + RETRY_MS, status.position));
                return;
            }
            Phase::Failed => {
                self.failed = true;
                self.playing = false;
                return;
            }
            // Stopped by itself: the file is over.
            Phase::Paused if left.is_some_and(|left| left <= 1.0) => {
                if self.sleep == Sleep::EndOfSong {
                    return self.fall_asleep();
                }
                return self.move_on(now, 0.0);
            }
            // iOS paused it: the headphones came out, or a call is about to be announced.
            Phase::Paused => {
                self.pause();
                self.paused_by_ios = Some(now);
                return;
            }
            Phase::Playing if self.steady_from.is_some_and(|from| status.position > from) => {
                self.steady_from = None;
            }
            _ => {}
        }
        if let Sleep::At { at } = self.sleep {
            if now >= at {
                return self.fall_asleep();
            }
        }
        let (Some(length), Some(left)) = (length, left) else {
            return;
        };
        if self.sleep == Sleep::EndOfSong {
            if left <= SLEEP_LEAD_S {
                self.fall_asleep();
            }
            return;
        }
        // A crossfade never takes more than half of a song, so a short song is still heard on its own.
        let fade_s = if self.next.is_some() { self.crossfade_s.min(length / 2.0) } else { 0.0 };
        let until_next = left - fade_s.max(if self.next.is_some() { LEAD_S } else { 0.0 });
        if until_next <= 0.0 {
            self.move_on(now, fade_s.min(left));
        } else if until_next <= PRELOAD_S && self.fade.is_none() {
            self.preload();
        }
    }

    fn fall_asleep(&mut self) {
        self.pause();
        self.sleep = Sleep::Off;
        self.events.push(Event::Slept);
    }

    /// Load the next song in the deck that doesn't play.
    fn preload(&mut self) {
        let Some(next) = &self.next else {
            return;
        };
        let other = 1 - self.now;
        if self.songs[other].as_ref().is_some_and(|song| song.id == next.id) {
            return;
        }
        self.decks[other].load(&next.url, 0.0);
        self.songs[other] = Some(next.clone());
    }

    /// The song is over, or close enough for the next one to fade in over `fade_s`.
    fn move_on(&mut self, now: f64, fade_s: f64) {
        let Some(next) = self.next.take() else {
            self.pause();
            self.finished = true;
            self.events.push(Event::Ended { next: None });
            return;
        };
        self.end_fade();
        let other = 1 - self.now;
        let is_there = self.songs[other].as_ref().is_some_and(|song| song.id == next.id);
        let status = self.decks[other].status();
        if !is_there || status.phase == Phase::Failed {
            self.decks[other].load(&next.url, 0.0);
        } else if status.position > 0.0 {
            // Left mid-song, as by "previous".
            self.decks[other].seek(0.0);
        }
        self.events.push(Event::Ended { next: Some(next.id.clone()) });
        self.songs[other] = Some(next);
        self.now = other;
        self.fresh();
        let len_ms = if fade_s > 0.0 { fade_s } else { LEAD_S } * 1000.0;
        self.fade = Some(Fade { at: now, len_ms, audible: fade_s > 0.0 });
        self.apply_volume(now);
        self.decks[other].play();
    }

    /// Stop the deck that plays out the last song, and empty it.
    fn end_fade(&mut self) {
        if self.fade.take().is_some() {
            let other = 1 - self.now;
            self.decks[other].unload();
            self.songs[other] = None;
            if self.karaoke.as_ref().is_some_and(|song| song.leaving) {
                self.end_karaoke();
            }
        }
    }

    fn apply_volume(&mut self, now: f64) {
        let asleep = self.sleep_level(now);
        for i in 0..2 {
            let gain = self.songs[i].as_ref().map_or(1.0, |song| song.gain.clamp(0.0, 1.0));
            // Equal power: the two songs together stay as loud as one.
            let fade = match self.fade {
                Some(Fade { at, len_ms, audible: true }) => {
                    let done = ((now - at) / len_ms).clamp(0.0, 1.0);
                    let turn = if i == self.now { done } else { 1.0 - done };
                    (turn * std::f64::consts::FRAC_PI_2).sin()
                }
                _ => 1.0,
            };
            let volume = gain * fade * asleep * self.volume.clamp(0.0, 1.0);
            let mixed = self.karaoke.as_ref().is_some_and(|song| song.heard && song.deck == i);
            if mixed {
                self.mix().set_volume(volume);
            }
            self.decks[i].set_volume(if mixed { 0.0 } else { volume });
        }
    }

    fn sleep_level(&mut self, now: f64) -> f64 {
        let left = match self.sleep {
            Sleep::Off => return 1.0,
            _ if !self.playing => return 1.0,
            Sleep::At { at } => (at - now) / 1000.0,
            Sleep::EndOfSong => {
                let status = self.decks[self.now].status();
                match status.duration {
                    Some(length) => length - status.position - SLEEP_LEAD_S,
                    None => return 1.0,
                }
            }
        };
        (left / SLEEP_FADE_S).clamp(0.0, 1.0)
    }
}

#[cfg(test)]
mod tests;
