//! Karaoke's sound. The page takes the singer out of a song piece by piece (apps/ui/src/karaoke) and
//! sends the song and each piece here. The mixer plays the two side by side, sample for sample, so the
//! singer can be turned down by any amount: what is heard is the song less some of (song − music).
//! The same as tape.ts, which does it where the page itself plays the sound.

/// Samples a second, of what the page sends and of what is played.
pub const RATE: f64 = 44_100.0;
/// Sound comes as 16-bit numbers with room for peaks up to 2.
const SCALE: f32 = 16_384.0;
/// The singer fades out or in over this long.
const SINGER_FADE_S: f64 = 0.15;
/// Jumps, starts and stops fade over this long, too short to hear, so that they never click.
const JUMP_FADE_S: f64 = 0.008;
/// Off by less than this, the song plays on: where Apple's player is, is only known roughly.
const TOLERANCE_S: f64 = 0.06;
/// The music must go on for this long after a spot for the singer to leave there.
const COVER_S: f64 = 0.5;

/// Both channels.
pub type Sound = [Vec<i16>; 2];

/// A piece of the song without its singer, from sample `from` of the song on.
pub struct Piece {
    pub from: usize,
    pub sound: Sound,
}

/// A song or a part of it from sample `from` on, and as much of its music as is made.
pub struct Tape {
    from: usize,
    song: Sound,
    music: Sound,
    /// The stretches of the music that are made, in samples of the song.
    made: Vec<(usize, usize)>,
}

impl Tape {
    /// None of its music is made yet.
    pub fn new(from: usize, song: Sound) -> Tape {
        let music = [vec![0; song[0].len()], vec![0; song[1].len()]];
        Tape { from, song, music, made: vec![] }
    }

    fn end(&self) -> usize {
        self.from + self.song[0].len().min(self.song[1].len())
    }

    fn record(&mut self, Piece { from, sound }: Piece) {
        let start = from.max(self.from);
        let end = (from + sound[0].len().min(sound[1].len())).min(self.end());
        if start >= end {
            return;
        }
        for (music, piece) in self.music.iter_mut().zip(&sound) {
            music[start - self.from..end - self.from]
                .copy_from_slice(&piece[start - from..end - from]);
        }
        // One stretch where it meets the others.
        let (mut first, mut last) = (start, end);
        self.made.retain(|&(a, b)| {
            let apart = b < first || a > last;
            if !apart {
                (first, last) = (first.min(a), last.max(b));
            }
            apart
        });
        self.made.push((first, last));
    }

    /// The music is made at sample `at` and goes on up to `to`, or to the end of the song.
    fn has_music(&self, at: usize, to: usize) -> bool {
        let to = to.min(self.end().saturating_sub(1));
        self.made.iter().any(|&(a, b)| at >= a && at < b && to < b)
    }
}

fn samples(seconds: f64) -> usize {
    (seconds.max(0.0) * RATE) as usize
}

/// Shared by the main thread, which says what to play, and the one that fills the speakers' buffers.
pub struct Mixer {
    tape: Option<Tape>,
    playing: bool,
    /// The sample of the song that plays next.
    at: usize,
    /// How much of the singer is taken out now.
    removed: f32,
    /// How much of the singer to leave in: 0 for none, 1 for the song as it is.
    singer: f32,
    volume: f32,
    /// The volume follows `volume` without a step.
    loud: f32,
    /// 0 to 1: dips to 0 for a jump, a stop or another tape.
    level: f32,
    next_tape: Option<(Tape, isize)>,
    /// Where to play on, or None to stop.
    next_at: Option<Option<usize>>,
    /// The last tape, kept for the main thread to free: that takes too long while sound plays.
    used: Option<Tape>,
}

impl Default for Mixer {
    fn default() -> Mixer {
        Mixer {
            tape: None,
            playing: false,
            at: 0,
            removed: 0.0,
            singer: 0.0,
            volume: 1.0,
            loud: 1.0,
            level: 0.0,
            next_tape: None,
            next_at: None,
            used: None,
        }
    }
}

impl Mixer {
    /// Play from this tape of the same song from now on, with the music made so far. `shift` is how
    /// many samples later it has the same sound.
    pub fn load(&mut self, mut tape: Tape, shift: isize) {
        if let Some(last) = self.newest() {
            for &(start, end) in &last.made {
                let (a, b) = (start - last.from, end - last.from);
                let sound = [&last.music[0], &last.music[1]].map(|music| music[a..b].to_vec());
                if let Some(from) = start.checked_add_signed(shift) {
                    tape.record(Piece { from, sound });
                }
            }
        }
        // One that was not reached yet had a shift of its own.
        let before = self.next_tape.take().map_or(0, |(_, shift)| shift);
        self.next_tape = Some((tape, before + shift));
        self.settle();
    }

    /// More of the music is made.
    pub fn add(&mut self, piece: Piece) {
        let coming = self.next_tape.as_mut().map(|(tape, _)| tape);
        if let Some(tape) = coming.or(self.tape.as_mut()) {
            tape.record(piece);
        }
    }

    /// Stop, and forget the song.
    pub fn clear(&mut self) {
        self.next_tape = Some((Tape::new(0, [vec![], vec![]]), 0));
        self.pause();
    }

    pub fn set_singer(&mut self, singer: f64) {
        self.singer = singer.clamp(0.0, 1.0) as f32;
    }

    pub fn set_volume(&mut self, volume: f64) {
        self.volume = volume as f32;
        if self.settled() {
            self.loud = self.volume;
        }
    }

    fn newest(&self) -> Option<&Tape> {
        self.next_tape.as_ref().map(|(tape, _)| tape).or(self.tape.as_ref())
    }

    /// The song can play from here at `seconds`.
    pub fn has(&self, seconds: f64) -> bool {
        self.newest().is_some_and(|t| (t.from..t.end()).contains(&samples(seconds)))
    }

    /// It can play without its singer at `seconds` and for a moment after.
    pub fn covers(&self, seconds: f64) -> bool {
        let (at, to) = (samples(seconds), samples(seconds + COVER_S));
        self.newest().is_some_and(|tape| tape.has_music(at, to))
    }

    /// The song is at `seconds` now: play from there, or play on when that is about right.
    pub fn play(&mut self, seconds: f64) {
        let wanted = samples(seconds);
        let now = match self.next_at {
            Some(next) => next,
            None => self.playing.then_some(self.at),
        };
        if now.is_some_and(|now| now.abs_diff(wanted) < samples(TOLERANCE_S)) {
            return;
        }
        self.next_at = Some(Some(wanted));
        self.settle();
    }

    pub fn pause(&mut self) {
        self.next_at = Some(None);
        self.settle();
    }

    /// Nothing is heard, not even a fade.
    pub fn silent(&self) -> bool {
        !self.playing
    }

    fn settled(&self) -> bool {
        !self.playing || self.level == 0.0
    }

    /// Called by the main thread: free what played before.
    pub fn tidy(&mut self) -> Option<Tape> {
        self.used.take()
    }

    /// With nothing to fade out first, changes happen at once.
    fn settle(&mut self) {
        if self.settled() {
            self.change();
        }
    }

    fn change(&mut self) {
        if let Some((tape, shift)) = self.next_tape.take() {
            self.used = self.tape.replace(tape);
            self.at = self.at.saturating_add_signed(shift);
        }
        match self.next_at.take() {
            Some(Some(at)) => {
                // A start or a jump doesn't fade the singer out: where the music is, they are gone.
                let gone = self.tape.as_ref().is_some_and(|tape| tape.has_music(at, at));
                self.removed = if gone { 1.0 - self.singer } else { 0.0 };
                (self.at, self.playing) = (at, true);
            }
            Some(None) => self.playing = false,
            None => {}
        }
        self.level = 0.0;
    }

    /// Fill both channels with what comes next.
    pub fn render(&mut self, left: &mut [f32], right: &mut [f32]) {
        let jump_step = (1.0 / (JUMP_FADE_S * RATE)) as f32;
        let singer_step = (1.0 / (SINGER_FADE_S * RATE)) as f32;
        // The singer must be back before the music made so far runs out.
        let ahead = samples(SINGER_FADE_S) + 512;
        let mut goal = 0.0;
        for (i, (left, right)) in left.iter_mut().zip(right).enumerate() {
            (*left, *right) = (0.0, 0.0);
            if self.next_tape.is_some() || self.next_at.is_some() {
                self.level = (self.level - jump_step).max(0.0);
                if self.level == 0.0 {
                    self.change();
                }
            } else {
                self.level = (self.level + jump_step).min(1.0);
            }
            let Some(tape) = self.tape.as_ref().filter(|_| self.playing) else {
                continue;
            };
            if i % 32 == 0 {
                let clear = tape.has_music(self.at, self.at + ahead);
                goal = if clear { 1.0 - self.singer } else { 0.0 };
            }
            self.removed += (goal - self.removed).clamp(-singer_step, singer_step);
            self.loud += (self.volume - self.loud).clamp(-jump_step, jump_step);
            if let Some(at) = self.at.checked_sub(tape.from).filter(|_| self.at < tape.end()) {
                let heard = |channel: usize| {
                    let song = f32::from(tape.song[channel][at]);
                    let music = f32::from(tape.music[channel][at]);
                    (song - (song - music) * self.removed) / SCALE * self.level * self.loud
                };
                (*left, *right) = (heard(0), heard(1));
            }
            self.at += 1;
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// `n` samples of the same loudness, half of it on the right.
    pub fn flat(n: usize, loud: i16) -> Sound {
        [vec![loud; n], vec![loud / 2; n]]
    }

    /// A song of `seconds` at loudness 1, with no music made yet.
    pub fn song(seconds: f64) -> Tape {
        Tape::new(0, flat(samples(seconds), 16_384))
    }

    /// Music at a quarter of the song's loudness.
    pub fn music(from_s: f64, to_s: f64) -> Piece {
        let sound = flat(samples(to_s) - samples(from_s), 4_096);
        Piece { from: samples(from_s), sound }
    }

    /// Play on for `seconds`. Answers with the left channel, after checking that the right one is half
    /// of it and that nothing ever jumps.
    fn hear(mixer: &mut Mixer, seconds: f64) -> Vec<f32> {
        let mut all = vec![];
        while all.len() < samples(seconds) {
            let (mut left, mut right) = ([0.0; 512], [0.0; 512]);
            mixer.render(&mut left, &mut right);
            assert!(left.iter().zip(&right).all(|(l, r)| (l / 2.0 - r).abs() < 1e-3));
            all.extend(left);
        }
        assert!(all.windows(2).all(|two| (two[0] - two[1]).abs() < 0.01), "a click");
        all
    }

    fn close(a: f32, b: f32) -> bool {
        (a - b).abs() < 1e-3
    }

    #[test]
    fn the_singer_leaves_where_the_music_is_made_and_comes_back_where_it_ends() {
        let mut mixer = Mixer::default();
        mixer.load(song(10.0), 0);
        mixer.play(0.0);
        assert!(close(hear(&mut mixer, 1.0)[40_000], 1.0));
        assert!(mixer.has(1.0) && !mixer.covers(1.0));
        mixer.add(music(1.0, 3.0));
        assert!(mixer.covers(1.0) && !mixer.covers(2.8) && !mixer.covers(0.5));
        let heard = hear(&mut mixer, 3.0);
        assert!(close(heard[samples(0.5)], 0.25));
        // Back before the music runs out at 3 s, which is 2 s from here.
        assert!(close(heard[samples(1.99)], 1.0));
        // Pieces that meet are one.
        mixer.add(music(6.0, 8.0));
        mixer.add(music(4.0, 6.0));
        assert!(mixer.covers(5.8));
    }

    #[test]
    fn the_slider_leaves_some_of_the_singer_in() {
        let mut mixer = Mixer::default();
        mixer.load(song(10.0), 0);
        mixer.add(music(0.0, 10.0));
        mixer.set_singer(0.5);
        mixer.play(0.0);
        assert!(close(hear(&mut mixer, 1.0)[40_000], 0.625));
        mixer.set_singer(1.0);
        assert!(close(hear(&mut mixer, 1.0)[40_000], 1.0));
        mixer.set_singer(0.0);
        mixer.set_volume(0.5);
        assert!(close(hear(&mut mixer, 1.0)[40_000], 0.125));
        // The song's last half second is covered too.
        assert!(mixer.covers(9.9) && !mixer.covers(10.1));
    }

    #[test]
    fn it_keeps_to_the_song_without_jumping_for_little() {
        let mut mixer = Mixer::default();
        mixer.load(song(10.0), 0);
        mixer.play(2.0);
        hear(&mut mixer, 1.0);
        let at = mixer.at;
        mixer.play(3.05);
        assert_eq!((mixer.next_at, mixer.at), (None, at));
        mixer.play(7.0);
        hear(&mut mixer, 1.0);
        assert!(mixer.at.abs_diff(samples(8.0)) < 1_500);
        mixer.pause();
        assert!(!mixer.silent());
        assert!(close(*hear(&mut mixer, 0.1).last().unwrap(), 0.0));
        assert!(mixer.silent());
        // Past the song there is only silence.
        mixer.play(9.9);
        let (mut left, mut right) = (vec![1.0; samples(0.2)], vec![1.0; samples(0.2)]);
        mixer.render(&mut left, &mut right);
        assert!(close(left[samples(0.05)], 1.0) && left.last() == Some(&0.0));
    }

    #[test]
    fn the_whole_song_takes_over_from_a_part_of_it() {
        let mut mixer = Mixer::default();
        mixer.load(Tape::new(samples(4.0), flat(samples(4.0), 16_384)), 0);
        mixer.add(music(4.0, 8.0));
        assert!(mixer.covers(5.0) && !mixer.has(3.9) && !mixer.has(8.1));
        mixer.play(5.0);
        hear(&mut mixer, 0.5);
        mixer.load(song(10.0), 100);
        // A piece that comes before the change goes on the new one.
        mixer.add(music(8.0, 10.0));
        assert!(mixer.has(1.0) && mixer.covers(5.0) && mixer.covers(7.9) && mixer.covers(8.5));
        let at = mixer.at;
        let heard = hear(&mut mixer, 0.5);
        assert!(close(*heard.last().unwrap(), 0.25));
        assert_eq!(mixer.at, at + heard.len() + 100);
        assert!(mixer.tidy().is_some());
        mixer.clear();
        hear(&mut mixer, 0.1);
        assert!(mixer.silent() && !mixer.has(5.0));
    }
}
