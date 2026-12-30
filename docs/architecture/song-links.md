# Getting a song's link

A song on YouTube is an audio file behind a long, temporary link. Looptone gets that link from
**InnerTube**, the private API YouTube's own apps use, and falls back to yt-dlp when that fails.

| Way | On a computer | On a phone |
| --- | --- | --- |
| InnerTube | About 0.1 s | About 0.1 s |
| yt-dlp | 2–5 s | About 22 s |

yt-dlp is slow because it is a separate program that starts anew for every song. The server is
already running, and sends one request.

## What happens when a song is played

1. A downloaded or local song plays from disk. Nothing below happens.
2. If the server already has a link that is still good, it uses that.
3. Otherwise it asks InnerTube which files the video has, and picks one.
4. If that fails, or takes more than 6 seconds, yt-dlp finds the link.
5. The server passes the audio from YouTube on to the page.

Downloads also try the direct link first, then yt-dlp.

## Why it asks as a Vision Pro

What YouTube answers depends on which of its apps seems to be asking. The first test
([phase0-spikes.md](../phase0-spikes.md), spike 4) asked as the iPhone app. Its links stopped after
about 1.1 MB, so every song failed, and yt-dlp was used for all of them.

YouTube's Vision Pro app gets plain links that serve the whole song, so the server now asks as that
one.

**The cost:** this API is private, and YouTube can change it at any time. That is why yt-dlp stays.
If every song suddenly starts slowly, look here first.

## Which file it picks

- **Sound:** Opus at about 130 kbps, then AAC at about 130 kbps, the same as yt-dlp's `bestaudio`.
  Never a dub, and never the copy with its loud and quiet parts evened out.
- **Picture,** for the video in Now Playing: at most 720p, MP4 if there is one, and H.264 above all,
  because every computer and phone has a chip that decodes it.

The same answer says how loud the song is, which even volume needs. That used to be a second request.

## Keeping links

Links are kept in memory until 5 minutes before they expire, so a song never starts on a dying one.
They last about 6 hours. Closing the app forgets them.

## When YouTube refuses a link

The server drops the link and gets a new one, once.

YouTube gives every session a visitor id. Since December 2026 about 1 in 3 is bad: every link made
with it stops after 1 MB, for every song. So the server tries the last byte of a song before it uses
its links, and if that is refused it takes a new visitor id, up to 5 times. Each try takes about
0.3 s. Only then does yt-dlp get its turn, whose own links YouTube often refuses as well.

## Getting links early

- **The next 2 songs in the queue** get their links ahead of time.
- **Songs that are likely next** are guessed: the one behind a screen's main Play button after half a
  second, or one the mouse rests on for 150 ms. A finger doesn't rest before it presses, so touch
  has no such guess.

At most 2 guesses run at once and 3 wait, and the oldest is dropped first. Guesses must never slow
down the song somebody did press.

## Where the code is

| Part | File |
| --- | --- |
| Asking InnerTube | `youtube.rs` |
| Picking the file, keeping links, guesses, falling back | `streams.rs` |
| Passing the audio on | `app.rs` |

They are in `apps/native/server/src`. The page's guesses are in `apps/ui/src/player/guess.ts`, and
the queue's next songs in `usePlayer.ts` beside it.
