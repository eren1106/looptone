<div align="center">
  <img src="apps/ui/public/favicon.svg" alt="" width="96" height="96" />
  <h1>Looptone</h1>
  <p>
    A self-hosted music player for desktop and the web. Stream any song, save the ones you love
    for offline, and keep your library on your own computer.
  </p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License: AGPL-3.0" /></a>
</div>

<p align="center">
  <img src="docs/screenshots/home-desktop.png" alt="Looptone's Home on desktop, with the queue open" />
</p>

## Features

- **Search anything**, or paste a playlist link to import it.
- **A Home built from your listening**: what you played lately, your artists, new releases, and
  what's popular in the languages you pick.
- **Likes and playlists stay on your computer.** No account, no sign-in.
- **Downloads** for offline listening, with their lyrics, plus your own music folder.
- **Synced lyrics**, with the song's video beside them.
- **Crossfade, an equalizer, volume levelling** and a sleep timer.
- **Karaoke**: turn the singer down, or off, while the song plays, and keep the backing vocals if
  you like. The vocals are removed on your
  own computer, and each song is kept so it plays straight away next time.
- **A mini player** on desktop, and a layout that fits phone-sized screens.
- **Stats**: a heatmap of every day you listened, your streak, top songs and artists, when you
  listen, and liked songs you haven't played in a while.

## Screenshots

<p align="center">
  <img src="docs/screenshots/lyrics-desktop.png" alt="Now Playing on desktop: the cover beside synced lyrics" width="49%" />
  <img src="docs/screenshots/playlist-desktop.png" alt="A playlist on desktop with a song playing" width="49%" />
</p>

<p align="center">
  <img src="docs/screenshots/home-mobile.png" alt="Home on a phone-sized screen" width="23%" />
  &nbsp;
  <img src="docs/screenshots/search-mobile.png" alt="Search results on a phone-sized screen" width="23%" />
  &nbsp;
  <img src="docs/screenshots/lyrics-mobile.png" alt="Synced lyrics on a phone-sized screen" width="23%" />
  &nbsp;
  <img src="docs/screenshots/playlist-mobile.png" alt="A playlist on a phone-sized screen with the mini player" width="23%" />
</p>

## Run it

You need:

- [Bun](https://bun.sh) 1.2 or newer
- For the browser version: [yt-dlp](https://github.com/yt-dlp/yt-dlp) on your PATH, and
  [Deno](https://deno.com), which yt-dlp uses for YouTube. The desktop app gets its own.
- For karaoke: a recent browser (the desktop app has what it needs). It is quickest with a graphics
  card the browser can use through WebGPU, as Chrome and Edge can, and runs on the processor without
- For the desktop app only: [Rust](https://www.rust-lang.org/tools/install) 1.89 or newer and the
  [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

### In the browser

```sh
git clone <this repo>
cd looptone
bun install
bun run --cwd apps/ui build
bun run --cwd apps/server start
```

Then open <http://127.0.0.1:4517>. The server only listens on your own computer.

### Desktop app (Windows)

```sh
bun desktop:build
```

The installer lands in `apps/native/src-tauri/target/release/bundle/nsis/`. The app downloads yt-dlp and Deno
from GitHub soon after its first start, checks them, and keeps yt-dlp up to date.

### Settings

| Variable            | What it does                       | Default                       |
| ------------------- | ---------------------------------- | ----------------------------- |
| `LOOPTONE_PORT`     | The port the server listens on     | `4517`                        |
| `LOOPTONE_DATA_DIR` | Where your library is stored       | See below                     |
| `LOOPTONE_YTDLP`    | The yt-dlp program to run          | `yt-dlp` on the PATH, or the desktop app's own |

Your library lives in `%APPDATA%\Looptone` on Windows, `~/Library/Application Support/Looptone`
on macOS, and `~/.local/share/looptone` on Linux.

## System design

Everything runs on your own computer. The only things that leave it are requests to YouTube and
LRCLIB, plus one download from GitHub if you set up karaoke.

```mermaid
flowchart TB
  subgraph computer["Your computer"]
    subgraph ui["UI · React"]
      subgraph worker["Vocal remover · web worker"]
        direction LR
        stft["Song becomes a<br/>pitch picture"] --> model["AI erases<br/>the singer"]
        model --> istft["Back to sound,<br/>played, then saved"]
      end
    end
    server["Server<br/>Rust or Bun, runs yt-dlp"]
    db[("SQLite<br/>library, plays, lyrics")]
    files[("Song files<br/>downloads, your folder")]
    karaoke[("Karaoke<br/>model, songs")]
    ui --> server
    server --> db & files & karaoke
  end
  subgraph internet["Internet"]
    direction LR
    youtube["YouTube<br/>songs, search"]
    lrclib["LRCLIB<br/>lyrics"]
    github["GitHub<br/>karaoke model, once"]
    youtube ~~~ lrclib ~~~ github
  end
  computer --> internet
```

The code is in four parts:

- **UI** (`apps/ui`): the whole app, written in React. It only talks to the server.
- **Server**: it listens on `127.0.0.1` only, so nothing else on your network can reach it. It
  keeps your library in SQLite and serves the UI. There are two, with the same API and the same
  library file. The Windows, Mac and Android apps have one in Rust built in (`apps/native/server`),
  which starts at once and takes little memory. The browser version runs the one in `apps/server`,
  on Bun and Hono.
- **Apps** (`apps/native`): one Tauri project for the Windows, Mac and Android apps. Each starts the server and opens the UI.
- **Shared logic** (`packages/core`): types, the queue, recommendation scoring, lyrics parsing and
  the vocal remover's audio maths, used by the UI and the Bun server.

## How it works

### Finding songs

- The server talks to **InnerTube**, the private API YouTube Music's own app uses. The Bun one does
  it through [youtubei.js](https://github.com/LuanRT/YouTube.js).
- It covers search, charts, artist and album pages, and what plays next.
- If it fails, the server searches with [yt-dlp](https://github.com/yt-dlp/yt-dlp) instead.

### Playing a song

Looptone streams with **progressive download over HTTP range requests**, like any web audio player.

1. The server asks YouTube for the song's direct audio address, which takes about a tenth of a
   second. If YouTube gives none, [yt-dlp](https://github.com/yt-dlp/yt-dlp) finds one in a few
   seconds.
2. The server keeps that address until just before YouTube expires it.
3. The player asks the server for the audio a piece at a time, and the server passes each request
   on to YouTube.
4. The next songs' addresses are fetched ahead, so they start without a wait.

Downloads use the same address, and are saved exactly as YouTube serves them, with no re-encoding.
They and your own music play from disk and never touch YouTube.

### Karaoke

The page removes the vocals itself; the server never runs the model. This is **in-browser
machine-learning inference**: [ONNX Runtime Web](https://onnxruntime.ai) runs UVR's
**MDX-Net HQ 4**, a music source separation model (or **MDX-Net KARA 2**, which takes out the lead
singer and leaves the backing vocals), on your graphics card through **WebGPU**, or on
the processor through **WebAssembly** where there is no graphics card to use.

It works live: the song keeps playing, and the singer goes as soon as the part you are at is done.

1. The page fetches the few seconds around where the song is, then the rest of it. For YouTube's
   WebM files it finds that part through the file's index, with an **HTTP range request**.
2. The song is cut into overlapping chunks of about 6 seconds, the size the model takes. The chunk
   you are about to hear goes first, and the order changes when you jump. This runs in a web
   worker, so the app stays smooth.
3. A **short-time Fourier transform (STFT)** turns each chunk into a spectrogram: a picture of how
   loud each pitch is over time.
4. The model reads that picture and draws it again without the singer. This is the heavy part,
   and the only part on the graphics card or on all of the processor's cores.
5. An inverse STFT turns it back into sound, and the chunks are faded into each other.
6. An **AudioWorklet** plays the song minus its singer. The singer is the song minus the
   instrumental, so the slider sets how much of that is taken away.
7. Once every chunk is done, the browser encodes the instrumental as **Opus** and uploads it. The
   server keeps it for next time.

Steps 2 to 5 use the same settings as
[audio-separator](https://github.com/nomadkaraoke/python-audio-separator), a Python tool for the
same models.

- The server downloads each model from GitHub once, when you ask for it, and checks its SHA-256
  before using it: 56 MB for all vocals, 53 MB more for the lead singer only.
- The model holds over 1 GB of memory while it is loaded, so it is let go 5 minutes after its last
  song.
- Songs over 20 minutes long are left as they are.
- A processor may be slower than the song. Then the singer goes at the first spot from which it can
  stay ahead to the end, which the button tells you, and the rest is made after the song ends, so
  that next time it plays without the singer from the start.
- Threads need shared memory, which a browser only gives a **cross-origin isolated** page. The
  servers send the page with the COOP and COEP headers that ask for it.

## Development

The repo is a Bun workspace: `packages/core` (shared logic), `apps/server` (Bun, Hono, SQLite),
`apps/ui` (React, Vite) and `apps/native` (Tauri, and the apps' server in Rust).

```sh
bun dev            # server and UI together; open http://localhost:5173
bun lint
bun typecheck
bun run test
cargo test --manifest-path apps/native/server/Cargo.toml
```

`bun dev` runs the Bun server. A change to the API or to how the library is stored goes into both
servers.

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## Status

Early: version 0.2.0. The desktop app is built for Windows. A phone app may come later.

## Disclaimer

Looptone isn't affiliated with YouTube or Google. It's for personal use: you're responsible for
following YouTube's terms and the laws where you live.

## License

[AGPL-3.0](LICENSE). You can use, change and share Looptone freely. If you share a changed
version, or run one as a service other people use, you must publish your source code under the
same license.
