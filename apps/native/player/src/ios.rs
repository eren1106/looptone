//! Apple's player, the lock screen's controls and the phone's interruptions. All of it lives on the
//! main thread, where Apple wants it.

use std::cell::RefCell;
use std::ptr::NonNull;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchTime};
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyObject, Bool};
use objc2::{msg_send, AnyThread, MainThreadMarker};
use objc2_av_foundation::{
    AVPlayer, AVPlayerActionAtItemEnd, AVPlayerItem, AVPlayerItemStatus, AVPlayerTimeControlStatus,
};
use objc2_avf_audio::{
    AVAudioEngine, AVAudioFormat, AVAudioSession, AVAudioSessionCategoryPlayback,
    AVAudioSessionInterruptionNotification, AVAudioSessionInterruptionOptionKey,
    AVAudioSessionInterruptionTypeKey, AVAudioSourceNode,
};
use objc2_core_audio_types::{AudioBuffer, AudioBufferList, AudioTimeStamp};
use objc2_core_foundation::CGSize;
use objc2_core_media::CMTime;
use objc2_foundation::{
    NSData, NSDictionary, NSMutableDictionary, NSNotification, NSNotificationCenter, NSNumber,
    NSString, NSURL,
};
use objc2_media_player::{
    MPChangePlaybackPositionCommandEvent, MPMediaItemArtwork, MPMediaItemPropertyAlbumTitle,
    MPMediaItemPropertyArtist, MPMediaItemPropertyArtwork, MPMediaItemPropertyPlaybackDuration,
    MPMediaItemPropertyTitle, MPNowPlayingInfoCenter, MPNowPlayingInfoPropertyElapsedPlaybackTime,
    MPNowPlayingInfoPropertyPlaybackRate, MPRemoteCommand, MPRemoteCommandCenter,
    MPRemoteCommandEvent, MPRemoteCommandHandlerStatus,
};
use objc2_ui_kit::{UIApplication, UIBackgroundTaskIdentifier, UIBackgroundTaskInvalid, UIImage};

use crate::engine::{Deck, Engine, Event, Made, Message, Phase, State, Status};
use crate::mixer::{Mixer, RATE};

/// How often the engine looks at the song while it plays.
const TICK: Duration = Duration::from_millis(100);
/// After the page is told of something it has to act on, it is called this often for this long: iOS
/// puts the page to sleep while the screen is off, unless the app talks to it.
const CALL_MS: f64 = 300.0;
const CALLS_MS: f64 = 15_000.0;
/// Times are given to Apple's player in parts of a second as small as this.
const TIMESCALE: i32 = 1000;

// A player of Apple's with one song.

struct AvDeck {
    player: Retained<AVPlayer>,
    item: Option<Retained<AVPlayerItem>>,
    /// Play as soon as the song is there.
    wanted: bool,
    /// Where to start, until the song is there to be moved.
    start: Option<f64>,
    /// Where a jump goes, until the player is there.
    jump: Option<f64>,
    /// Counts the jumps that are done, and the jumps asked for.
    landed: Arc<AtomicUsize>,
    jumps: usize,
    /// Why this song failed is in the log.
    explained: bool,
}

impl AvDeck {
    fn new(mtm: MainThreadMarker) -> AvDeck {
        // SAFETY: on the main thread, as the marker says.
        let player = unsafe {
            let player = AVPlayer::new(mtm);
            player.setActionAtItemEnd(AVPlayerActionAtItemEnd::Pause);
            player
        };
        AvDeck {
            player,
            item: None,
            wanted: false,
            start: None,
            jump: None,
            landed: Arc::default(),
            jumps: 0,
            explained: false,
        }
    }

    fn jump_to(&mut self, seconds: f64) {
        self.jumps += 1;
        self.jump = Some(seconds);
        let (landed, this) = (self.landed.clone(), self.jumps);
        let done = RcBlock::new(move |_: Bool| {
            landed.fetch_max(this, Ordering::Relaxed);
        });
        // SAFETY: the song is ready, which a jump with a completion handler needs.
        unsafe {
            let at = CMTime::with_seconds(seconds, TIMESCALE);
            let exactly = CMTime::with_seconds(0.0, TIMESCALE);
            self.player.seekToTime_toleranceBefore_toleranceAfter_completionHandler(
                at, exactly, exactly, &done,
            );
        }
    }

    /// The song became ready: move it to its start, and play it if that was asked for.
    fn begin(&mut self) {
        if let Some(seconds) = self.start.take().filter(|seconds| *seconds > 0.0) {
            self.jump_to(seconds);
        }
        if std::mem::take(&mut self.wanted) {
            // SAFETY: a plain call on the main thread.
            unsafe { self.player.play() };
        }
    }
}

impl Deck for AvDeck {
    fn load(&mut self, url: &str, from_s: f64) {
        self.unload();
        let Some(url) = NSURL::URLWithString(&NSString::from_str(url)) else {
            return;
        };
        let mtm = MainThreadMarker::from(&*self.player);
        // SAFETY: on the main thread, as the marker says.
        unsafe {
            let item = AVPlayerItem::playerItemWithURL(&url, mtm);
            self.player.replaceCurrentItemWithPlayerItem(Some(&item));
            self.item = Some(item);
        }
        self.start = Some(from_s);
        self.explained = false;
    }

    fn unload(&mut self) {
        // SAFETY: plain calls on the main thread.
        unsafe {
            self.player.pause();
            self.player.replaceCurrentItemWithPlayerItem(None);
        }
        (self.item, self.wanted, self.start, self.jump) = (None, false, None, None);
    }

    fn play(&mut self) {
        if self.start.is_some() {
            self.wanted = true;
        } else {
            // SAFETY: a plain call on the main thread.
            unsafe { self.player.play() };
        }
    }

    fn pause(&mut self) {
        self.wanted = false;
        // SAFETY: a plain call on the main thread.
        unsafe { self.player.pause() };
    }

    fn seek(&mut self, seconds: f64) {
        if self.start.is_some() {
            self.start = Some(seconds);
        } else if self.item.is_some() {
            self.jump_to(seconds);
        }
    }

    fn set_volume(&mut self, volume: f64) {
        // SAFETY: a plain call on the main thread.
        unsafe { self.player.setVolume(volume as f32) };
    }

    fn status(&mut self) -> Status {
        let Some(item) = self.item.clone() else {
            return Status { phase: Phase::Failed, position: 0.0, duration: None };
        };
        // SAFETY: plain calls on the main thread.
        unsafe {
            let ready = item.status();
            if ready == AVPlayerItemStatus::ReadyToPlay && self.start.is_some() {
                self.begin();
            }
            if self.landed.load(Ordering::Relaxed) >= self.jumps {
                self.jump = None;
            }
            let time = self.player.currentTime().seconds();
            let time = if time.is_finite() { time.max(0.0) } else { 0.0 };
            let duration = item.duration().seconds();
            let stopped = self.player.rate() == 0.0;
            let phase = if ready == AVPlayerItemStatus::Failed {
                Phase::Failed
            } else if self.start.is_some() {
                Phase::Loading
            } else if stopped && item.error().is_some() {
                // The song broke off partway.
                Phase::Failed
            } else if stopped {
                Phase::Paused
            } else if self.player.timeControlStatus() == AVPlayerTimeControlStatus::Playing {
                Phase::Playing
            } else {
                Phase::Waiting
            };
            if phase == Phase::Failed && !std::mem::replace(&mut self.explained, true) {
                eprintln!("Looptone: can't play the song: {:?}", item.error());
            }
            Status {
                phase,
                position: self.start.or(self.jump).unwrap_or(time),
                duration: Some(duration).filter(|d| d.is_finite() && *d > 0.0),
            }
        }
    }
}

/// Fills the speakers' buffers with karaoke's sound. It only runs while there is some.
struct Speaker(Retained<AVAudioEngine>);

impl Speaker {
    fn new(mixer: Arc<Mutex<Mixer>>) -> Option<Speaker> {
        let fill = RcBlock::new(
            move |_: NonNull<Bool>,
                  _: NonNull<AudioTimeStamp>,
                  frames: u32,
                  buffers: NonNull<AudioBufferList>| {
                // SAFETY: the format below asks for one buffer of floats for each of two channels, and
                // each has room for `frames` of them.
                let [left, right] = unsafe {
                    let list = buffers.as_ref();
                    if list.mNumberBuffers < 2 {
                        return -1;
                    }
                    let first = (&raw const (*buffers.as_ptr()).mBuffers).cast::<AudioBuffer>();
                    let channel = |i: usize| {
                        let buffer = &*first.add(i);
                        std::slice::from_raw_parts_mut(buffer.mData.cast::<f32>(), frames as usize)
                    };
                    [channel(0), channel(1)]
                };
                mixer.lock().unwrap_or_else(PoisonError::into_inner).render(left, right);
                0
            },
        );
        // SAFETY: plain calls, and a block with the signature Apple asks for, which the node keeps.
        unsafe {
            let format = AVAudioFormat::initStandardFormatWithSampleRate_channels(
                AVAudioFormat::alloc(),
                RATE,
                2,
            )?;
            let source = AVAudioSourceNode::initWithFormat_renderBlock(
                AVAudioSourceNode::alloc(),
                &format,
                RcBlock::as_ptr(&fill),
            );
            let engine = AVAudioEngine::new();
            engine.attachNode(&source);
            engine.connect_to_format(&source, &engine.mainMixerNode(), Some(&format));
            Some(Speaker(engine))
        }
    }

    /// Other headphones stop it too, so this is called again and again. False when it can't run.
    fn run(&self, on: bool) -> bool {
        // SAFETY: plain calls on the main thread.
        unsafe {
            if self.0.isRunning() == on {
                return true;
            }
            if !on {
                self.0.pause();
                return true;
            }
            match self.0.startAndReturnError() {
                Ok(()) => {
                    eprintln!("Looptone: karaoke plays");
                    true
                }
                Err(e) => {
                    eprintln!("Looptone: can't play karaoke: {e:?}");
                    false
                }
            }
        }
    }
}

// The app's one player.

struct Player {
    engine: Engine<AvDeck>,
    /// From the first karaoke song on.
    speaker: Option<Speaker>,
    tell: Box<dyn Fn(Event)>,
    /// Called when a song waits for its sound, which comes from the app's own server.
    wake_server: Box<dyn Fn()>,
    waiting: bool,
    ticking: bool,
    /// Until when the page is kept awake, and when it was last called.
    calls_until: f64,
    called_at: f64,
    /// The sound has been turned on for this app.
    session_on: bool,
    /// The picture on the lock screen, and the address it came from.
    artwork: Option<(String, Retained<MPMediaItemArtwork>)>,
    /// The address of the picture that was asked for last.
    artwork_asked: String,
    /// What the lock screen shows.
    shown: Option<(State, bool)>,
    awake: Rc<RefCell<Awake>>,
}

thread_local! {
    static PLAYER: RefCell<Option<Player>> = const { RefCell::new(None) };
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs_f64() * 1000.0
}

/// Do something with the player, on the main thread, after whatever runs there now.
fn on_main(act: impl FnOnce(&mut Player) + Send + 'static) {
    DispatchQueue::main().exec_async(move || {
        PLAYER.with_borrow_mut(|player| {
            if let Some(player) = player {
                act(player);
                player.after();
            }
        });
    });
}

/// Get ready to play. `tell` hears what the page has to know, and `wake_server` is called when a
/// song waits for its sound. Both on the main thread.
pub fn start(tell: impl Fn(Event) + Send + 'static, wake_server: impl Fn() + Send + 'static) {
    DispatchQueue::main().exec_async(move || {
        let mtm = MainThreadMarker::new().expect("the main queue runs on the main thread");
        let engine = Engine::new([AvDeck::new(mtm), AvDeck::new(mtm)]);
        PLAYER.set(Some(Player {
            engine,
            speaker: None,
            tell: Box::new(tell),
            wake_server: Box::new(wake_server),
            waiting: false,
            ticking: false,
            calls_until: 0.0,
            called_at: 0.0,
            session_on: false,
            artwork: None,
            artwork_asked: String::new(),
            shown: None,
            awake: Rc::default(),
        }));
        listen_to_lock_screen();
        listen_to_interruptions();
    });
}

/// Do what the page asks.
pub fn handle(message: Message) {
    on_main(move |player| player.engine.handle(message, now_ms()));
}

/// The page made more of song `id` for karaoke.
pub fn hear(id: String, made: Made) {
    on_main(move |player| player.engine.hear(&id, made, now_ms()));
}

impl Player {
    /// Something may have changed: tell the page and the lock screen, and keep looking while a song
    /// plays.
    fn after(&mut self) {
        if self.engine.playing() {
            self.turn_sound_on();
        } else {
            self.session_on = false;
        }
        self.play_karaoke();
        let state = self.engine.state();
        if state.waiting && !self.waiting {
            (self.wake_server)();
        }
        self.waiting = state.waiting;
        // Between songs the app makes no sound, and iOS would put it to sleep before the page has
        // found the next one.
        if state.playing && !state.waiting {
            Awake::end(&self.awake);
        }
        let now = now_ms();
        let mut events = self.engine.events(now);
        if events.iter().any(|event| !matches!(event, Event::State(_))) {
            Awake::begin(&self.awake);
            self.calls_until = now + CALLS_MS;
        }
        let calling = now < self.calls_until;
        if events.is_empty() && calling && now - self.called_at >= CALL_MS {
            events.push(Event::State(state.clone()));
        }
        if !events.is_empty() {
            self.called_at = now;
        }
        for event in events {
            (self.tell)(event);
        }
        self.show(state);
        if (self.engine.busy() || calling) && !self.ticking {
            self.ticking = true;
            let when = DispatchTime::try_from(TICK).expect("a short time");
            let _ = DispatchQueue::main().after(when, || {
                on_main(|player| {
                    player.ticking = false;
                    player.engine.tick(now_ms());
                });
            });
        }
    }

    fn play_karaoke(&mut self) {
        let on = self.engine.karaoke_sounds();
        if on && self.speaker.is_none() {
            self.speaker = Speaker::new(self.engine.mixer());
        }
        let runs = self.speaker.as_ref().map_or(!on, |speaker| speaker.run(on));
        if !runs {
            // Nothing would be heard: back to the song as it is.
            self.engine.karaoke_broke(now_ms());
            self.speaker = None;
        }
    }

    /// Say that this app plays music: it goes on with the screen off and with the phone on silent,
    /// and other apps' music stops.
    fn turn_sound_on(&mut self) {
        if self.session_on {
            return;
        }
        // SAFETY: plain calls; the category is a constant of the system's.
        let on = unsafe {
            let session = AVAudioSession::sharedInstance();
            AVAudioSessionCategoryPlayback
                .map_or(Ok(()), |playback| session.setCategory_error(playback))
                .and_then(|()| session.setActive_error(true))
        };
        match on {
            Ok(()) => self.session_on = true,
            Err(e) => eprintln!("Looptone: can't turn the sound on: {e}"),
        }
    }

    /// Put the song on the lock screen. iOS counts the seconds by itself, so it only has to hear of
    /// changes and jumps.
    fn show(&mut self, state: State) {
        let Some(song) = self.engine.song().cloned() else {
            return;
        };
        let picture = self.artwork.as_ref().filter(|(url, _)| *url == song.artwork_url);
        let has_picture = picture.is_some();
        if let Some((shown, had_picture)) = &self.shown {
            // While a song plays, the time it was last told of moves on by itself.
            let same = State { position: shown.position, ..state.clone() } == *shown;
            if same && *had_picture == has_picture {
                return;
            }
        }
        let info = NSMutableDictionary::<NSString, AnyObject>::new();
        // SAFETY: each key gets the kind of value Apple asks for; the keys are constants.
        unsafe {
            let text = |key: &NSString, value: &str| {
                info.insert(key, &*NSString::from_str(value));
            };
            let number = |key: &NSString, value: f64| {
                info.insert(key, &*NSNumber::numberWithDouble(value));
            };
            text(MPMediaItemPropertyTitle, &song.title);
            text(MPMediaItemPropertyArtist, &song.artist);
            text(MPMediaItemPropertyAlbumTitle, &song.album);
            if state.duration > 0.0 {
                number(MPMediaItemPropertyPlaybackDuration, state.duration);
            }
            number(MPNowPlayingInfoPropertyElapsedPlaybackTime, state.position);
            let moving = state.playing && !state.waiting;
            number(MPNowPlayingInfoPropertyPlaybackRate, if moving { 1.0 } else { 0.0 });
            if let Some((_, picture)) = picture {
                info.insert(MPMediaItemPropertyArtwork, &**picture);
            }
            let info: &NSDictionary<NSString, AnyObject> = &info;
            MPNowPlayingInfoCenter::defaultCenter().setNowPlayingInfo(Some(info));
        }
        self.shown = Some((state, has_picture));
        if !has_picture && self.artwork_asked != song.artwork_url {
            self.artwork_asked = song.artwork_url.clone();
            fetch_artwork(song.artwork_url);
        }
    }
}

/// Load a song's picture, off the main thread.
fn fetch_artwork(url: String) {
    if url.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        let data = NSURL::URLWithString(&NSString::from_str(&url))
            .and_then(|address| NSData::dataWithContentsOfURL(&address));
        let Some(bytes) = data.map(|data| data.to_vec()) else {
            return;
        };
        on_main(move |player| {
            if let Some(picture) = artwork(&bytes) {
                player.artwork = Some((url, picture));
            }
        });
    });
}

fn artwork(bytes: &[u8]) -> Option<Retained<MPMediaItemArtwork>> {
    let image = UIImage::initWithData(UIImage::alloc(), &NSData::with_bytes(bytes))?;
    // SAFETY: reads a property.
    let size = unsafe { image.size() };
    let give = RcBlock::new(move |_: CGSize| NonNull::from(&*image));
    // SAFETY: the signature in Apple's documentation. The block keeps the picture for as long as the
    // artwork keeps the block. The bindings know this method with the Mac's kind of picture only.
    unsafe {
        let empty: Allocated<MPMediaItemArtwork> = MPMediaItemArtwork::alloc();
        msg_send![empty, initWithBoundsSize: size, requestHandler: &*give]
    }
}

/// The buttons on the lock screen, in Control Center, on headphones and in a car.
fn listen_to_lock_screen() {
    type Event = NonNull<MPRemoteCommandEvent>;
    let on = |command: &MPRemoteCommand, act: fn(&mut Player)| {
        let heard = RcBlock::new(move |_: Event| {
            on_main(act);
            MPRemoteCommandHandlerStatus::Success
        });
        // SAFETY: the block has the signature Apple asks for. It is never taken away again.
        unsafe { command.addTargetWithHandler(&heard) };
    };
    // SAFETY: plain calls on the main thread, and the event a position command sends is of the kind
    // Apple says.
    unsafe {
        let buttons = MPRemoteCommandCenter::sharedCommandCenter();
        on(&buttons.playCommand(), |player| player.engine.play());
        on(&buttons.pauseCommand(), |player| player.engine.pause());
        on(&buttons.togglePlayPauseCommand(), |player| {
            if player.engine.playing() {
                player.engine.pause();
            } else {
                player.engine.play();
            }
        });
        on(&buttons.nextTrackCommand(), |player| player.engine.skip(false));
        on(&buttons.previousTrackCommand(), |player| player.engine.skip(true));
        let dragged = RcBlock::new(|event: Event| {
            let event: NonNull<MPChangePlaybackPositionCommandEvent> = event.cast();
            let seconds = event.as_ref().positionTime();
            on_main(move |player| {
                player.engine.seek(seconds);
                player.shown = None;
            });
            MPRemoteCommandHandlerStatus::Success
        });
        buttons.changePlaybackPositionCommand().addTargetWithHandler(&dragged);
    }
}

/// Calls, alarms and other apps' sound.
fn listen_to_interruptions() {
    const ENDED: usize = 0;
    const SHOULD_RESUME: usize = 1;
    let heard = RcBlock::new(|notification: NonNull<NSNotification>| {
        // SAFETY: the system gives a notification that lives for this call, with numbers under these
        // keys.
        let (kind, options) = unsafe {
            let info = notification.as_ref().userInfo();
            let number = |key: Option<&NSString>| {
                let value = info.as_ref()?.objectForKey(key?)?;
                Some(value.downcast::<NSNumber>().ok()?.as_usize())
            };
            (
                number(AVAudioSessionInterruptionTypeKey),
                number(AVAudioSessionInterruptionOptionKey).unwrap_or(0),
            )
        };
        let over = kind == Some(ENDED);
        on_main(move |player| {
            // The sound is the other app's until it is asked for again.
            player.session_on = false;
            if over {
                player.engine.interruption_over(options & SHOULD_RESUME != 0);
            } else {
                player.engine.interrupted(now_ms());
            }
        });
    });
    // SAFETY: the block takes a notification, as Apple asks. It listens for as long as the app runs.
    unsafe {
        let observer = NSNotificationCenter::defaultCenter()
            .addObserverForName_object_queue_usingBlock(
                AVAudioSessionInterruptionNotification,
                None,
                None,
                &heard,
            );
        std::mem::forget(observer);
    }
}

// Time to work with the screen off.

/// Asks iOS not to put the app to sleep for a moment, about half a minute at most.
#[derive(Default)]
struct Awake {
    task: Option<UIBackgroundTaskIdentifier>,
}

impl Awake {
    fn begin(this: &Rc<RefCell<Awake>>) {
        Awake::end(this);
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let me = this.clone();
        // iOS calls this on the main thread when the time is up, and ends an app that doesn't stop.
        let time_is_up = RcBlock::new(move || Awake::end(&me));
        let name = NSString::from_str("next song");
        let task = UIApplication::sharedApplication(mtm)
            .beginBackgroundTaskWithName_expirationHandler(Some(&name), Some(&time_is_up));
        // SAFETY: a constant of the system's.
        if task != unsafe { UIBackgroundTaskInvalid } {
            this.borrow_mut().task = Some(task);
        }
    }

    fn end(this: &Rc<RefCell<Awake>>) {
        let task = this.borrow_mut().task.take();
        if let (Some(task), Some(mtm)) = (task, MainThreadMarker::new()) {
            UIApplication::sharedApplication(mtm).endBackgroundTask(task);
        }
    }
}
