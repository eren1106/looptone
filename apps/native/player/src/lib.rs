//! Plays the songs in the iPhone app. iOS stops a web page's sound soon after the screen locks, so
//! there the app plays with Apple's own player, and the page (apps/ui/src/player/iosOutput.ts) only
//! tells it what to play. `engine` decides what happens when and runs anywhere, so its tests do too;
//! `ios` is Apple's player, the lock screen and the phone's interruptions.

#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
mod engine;
#[cfg(target_os = "ios")]
mod ios;
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
mod mixer;

pub use engine::{Command, Event, Made, Message};
#[cfg(target_os = "ios")]
pub use ios::{handle, hear, start};
pub use mixer::{Piece, Sound, Tape};
