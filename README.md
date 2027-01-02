<div align="center">
  <img src="apps/ui/public/favicon.svg" alt="" width="96" height="96" />
  <h1>Looptone</h1>
  <p>
    A self-hosted music player for desktop, Android and the web. Stream any song, save the ones you love
    for offline, and keep your library on your own device.
  </p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License: AGPL-3.0" /></a>
</div>

<p align="center">
  <img src="docs/screenshots/home-desktop.png" alt="Looptone's Home on desktop, with the queue open" />
</p>

## Features

- **Search anything**, or paste a playlist link to import it.
- **A Home built from your listening**: what you played lately, your artists, songs picked for
  you, new releases, and what's popular in the languages you pick.
- **Likes and playlists stay on your device.** No account, no sign-in.
- **Downloads** for offline listening, with their lyrics, plus your own music folder.
- **Synced lyrics**, with the song's video beside them.
- **Crossfade, an equalizer, volume levelling** and a sleep timer.
- **Karaoke**: turn the singer down, or off, while the song plays, and keep the backing vocals if
  you like. The vocals are removed on your own device, and each song is kept so it plays
  straight away next time. The Android app uses a lighter model, which can leave a faint singer.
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

- [Node](https://nodejs.org) 22.18 or newer, and [pnpm](https://pnpm.io/installation)
- [Rust](https://www.rust-lang.org/tools/install) 1.89 or newer
- For the browser version: [yt-dlp](https://github.com/yt-dlp/yt-dlp) on your PATH, and
  [Deno](https://deno.com), which yt-dlp uses for YouTube. The desktop app gets its own.
- For karaoke: a recent browser (the desktop app has what it needs). It is quickest with a graphics
  card the browser can use through WebGPU, as Chrome and Edge can, and runs on the processor without
- For the desktop app only: the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

### In the browser

```sh
git clone <this repo>
cd looptone
pnpm install
pnpm -C apps/ui build
pnpm -C apps/native/server start
```

The first start builds the server, which takes a few minutes. Then open <http://127.0.0.1:4517>. The server only listens on your own computer.

### In Docker

Looptone runs in a container that sees none of your files, at <https://looptone.local>.

1. Make a secret key: `(umask 077; echo "LOOPTONE_TOKEN=$(openssl rand -hex 32)" > .env)`
2. Point the name at your own computer: add `127.0.0.1 looptone.local` to `/etc/hosts`.
3. Start it: `docker compose up -d --build`
4. Copy the certificate out, and make your computer trust it:
   `docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt looptone-root.crt`
5. Open `https://looptone.local/?token=<the key in .env>`. The browser keeps the key in a cookie until
   it closes.

The library is in the `looptone_library` volume: `docker compose down` keeps it, and
`docker compose down -v` deletes it. yt-dlp can't update itself here: change its version in the
`Dockerfile` and build again.

### Desktop app (Windows)

```sh
pnpm desktop:build
```

The installer lands in `apps/native/src-tauri/target/release/bundle/nsis/`. The app downloads yt-dlp and Deno
from GitHub soon after its first start, checks them, and keeps yt-dlp up to date.

### Settings

| Variable            | What it does                       | Default                       |
| ------------------- | ---------------------------------- | ----------------------------- |
| `LOOPTONE_PORT`     | The port the server listens on     | `4517`                        |
| `LOOPTONE_HOST`     | The IP address the server listens on. Any but your own computer's needs `LOOPTONE_TOKEN` | `127.0.0.1` |
| `LOOPTONE_TOKEN`    | A secret key every request must carry. Open `/?token=<key>` once | None |
| `LOOPTONE_DATA_DIR` | Where your library is stored       | See below                     |
| `LOOPTONE_YTDLP`    | The yt-dlp program to run          | `yt-dlp` on the PATH, or the desktop app's own |

Your library lives in `%APPDATA%\Looptone` on Windows, `~/Library/Application Support/Looptone`
on macOS, and `~/.local/share/looptone` on Linux.

## System design

Everything runs on your own device. The only things that leave it are requests to YouTube and
LRCLIB, and downloads: yt-dlp and Deno from GitHub for the desktop app, which keeps yt-dlp up to
date, and, if you set up karaoke, the models that remove the vocals (MDX-Net HQ 4 and KARA 2 from
GitHub, Spleeter from Hugging Face). Once downloaded, the models run on your own device.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/system-design-dark.svg" />
    <img src="docs/system-design-light.svg" alt="On your computer, the UI talks to the server, which keeps your library and song files, and the vocal remover takes out the singer for karaoke using MDX-Net. From the internet, the server gets songs from YouTube and synced lyrics from LRCLIB." />
  </picture>
</p>

The code is in four parts:

- **UI** (`apps/ui`): the whole app, written in React. It gets everything from the server except
  cover pictures, which load straight from YouTube.
- **Server** (`apps/native/server`): written in Rust, so it starts at once and takes little memory.
  It listens on `127.0.0.1` unless told otherwise, so nothing else on your network can reach it. It keeps your
  library in SQLite and serves the UI. The Windows, Mac and Android apps have it built in; for the
  browser version it runs on its own.
- **Apps** (`apps/native`): one Tauri project for the Windows, Mac and Android apps. Each starts the server and opens the UI.
- **Shared logic** (`packages/core`): types, the queue, YouTube links and the vocal remover's audio
  maths, used by the UI and the landing site.

## How it works

### Finding songs

- The server talks to **InnerTube**, the private API YouTube Music's own app uses.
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
the processor through **WebAssembly** where there is no graphics card to use. Slower computers can
pick a light model in Settings, Deezer's **Spleeter**, and the Android app always uses it.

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

- The server downloads each model once, when you ask for it, and checks its SHA-256 before using
  it: 56 MB for all vocals, 53 MB more for the lead singer only, 20 MB for the light one.
- The model holds over 1 GB of memory while it is loaded, so it is let go 5 minutes after its last
  song.
- Songs over 20 minutes long are left as they are.
- A processor may be slower than the song. Then the singer goes at the first spot from which it can
  stay ahead to the end, which the button tells you, and the rest is made after the song ends, so
  that next time it plays without the singer from the start.
- Threads need shared memory, which a browser only gives a **cross-origin isolated** page. The
  server sends the page with the COOP and COEP headers that ask for it.

## Development

The repo is a pnpm workspace: `packages/core` (shared logic), `apps/ui` (React, Vite) and
`apps/native` (Tauri, and the server in Rust).

```sh
pnpm dev            # server and UI together; open http://localhost:5173
pnpm lint
pnpm typecheck
pnpm test
cargo test --manifest-path apps/native/server/Cargo.toml
```

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## Status

Early: version 0.4.0. There are apps for Windows, Macs with Apple silicon, and arm64 Android phones.

## Disclaimer

Looptone isn't affiliated with YouTube or Google. It's for personal use: you're responsible for
following YouTube's terms and the laws where you live.

## License

[AGPL-3.0](LICENSE). You can use, change and share Looptone freely. If you share a changed
version, or run one as a service other people use, you must publish your source code under the
same license.
