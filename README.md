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
- **Karaoke**: turn off the singer on any song. The vocals are removed on your own graphics
  card, and each song is kept so it plays straight away next time.
- **A mini player** on desktop, and a layout that fits phone-sized screens.
- **Stats**: a heatmap of every day you listened, your streak, top songs and artists, when you
  listen, and liked songs you haven't played in a while.

## Screenshots

<p align="center">
  <img src="docs/screenshots/lyrics-desktop.png" alt="Now Playing on desktop: the cover beside synced lyrics" width="49%" />
  <img src="docs/screenshots/playlist-desktop.png" alt="A playlist on desktop with a song playing" width="49%" />
</p>

<p align="center">
  <img src="docs/screenshots/home-mobile.png" alt="Home on a phone-sized screen" width="30%" />
  &nbsp;
  <img src="docs/screenshots/lyrics-mobile.png" alt="Synced lyrics on a phone-sized screen" width="30%" />
  &nbsp;
  <img src="docs/screenshots/playlist-mobile.png" alt="A playlist on a phone-sized screen with the mini player" width="30%" />
</p>

## Run it

You need:

- [Bun](https://bun.sh) 1.2 or newer
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) on your PATH, and [Deno](https://deno.com), which
  yt-dlp uses for YouTube
- For karaoke: a browser with WebGPU (Chrome or Edge 113 or newer; the desktop app has it)
- For the desktop app only: [Rust](https://www.rust-lang.org/tools/install) 1.84 or newer and the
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

The installer lands in `apps/desktop/src-tauri/target/release/bundle/nsis/`. To ship yt-dlp and
Deno inside the app, so it runs without them on the PATH, put them in
`apps/desktop/src-tauri/binaries/` first, named with your Rust target, for example
`yt-dlp-x86_64-pc-windows-msvc.exe` and `deno-x86_64-pc-windows-msvc.exe`.

### Settings

| Variable            | What it does                       | Default                       |
| ------------------- | ---------------------------------- | ----------------------------- |
| `LOOPTONE_PORT`     | The port the server listens on     | `4517`                        |
| `LOOPTONE_DATA_DIR` | Where your library is stored       | See below                     |
| `LOOPTONE_YTDLP`    | The yt-dlp program to run          | `yt-dlp` on the PATH          |

Your library lives in `%APPDATA%\Looptone` on Windows, `~/Library/Application Support/Looptone`
on macOS, and `~/.local/share/looptone` on Linux.

## System design

Everything runs on your own computer. The only things that leave it are requests to YouTube and
LRCLIB, plus one download from GitHub if you set up karaoke.

```mermaid
flowchart LR
  subgraph computer["Your computer"]
    direction LR
    ui["UI<br/>React, in a browser<br/>or the desktop window"]
    server["Looptone server<br/>Bun + Hono<br/>127.0.0.1:4517"]
    db[("SQLite<br/>likes, playlists,<br/>plays, lyrics")]
    disk[("Downloads and<br/>your music folder")]
    ytdlp["yt-dlp"]
    ui -- "/api, /stream" --> server
    server --> db
    server -- "plays from disk" --> disk
    server -- "runs" --> ytdlp
    ytdlp -- "saves downloads" --> disk
  end
  youtube["YouTube"]
  lrclib["LRCLIB"]
  server -- "search, Home, artists<br/>(youtubei.js)" --> youtube
  ytdlp -- "audio address" --> youtube
  server -- "audio, passed through" --> youtube
  server -- "lyrics" --> lrclib
```

- **UI** (`apps/ui`): the whole app, written in React. It only talks to the server.
- **Server** (`apps/server`): listens on `127.0.0.1` only, so nothing else on your network can
  reach it. It keeps your library in SQLite and serves the UI.
- **Finding songs**: [youtubei.js](https://github.com/LuanRT/YouTube.js) does search, Home,
  charts, artist and album pages. When it fails, the server searches with yt-dlp instead.
- **Playing songs**: [yt-dlp](https://github.com/yt-dlp/yt-dlp) finds a song's audio address, and
  the server streams the audio through to the UI. Downloaded songs and your own music folder play
  from disk and never touch YouTube.
- **Lyrics**: from [LRCLIB](https://lrclib.net), saved in SQLite once found.
- **Karaoke**: the UI removes the vocals itself, in a background worker on your graphics card
  ([ONNX Runtime Web](https://onnxruntime.ai) on WebGPU, running UVR's MDX-Net HQ 4 model). The
  server downloads the 56 MB model from GitHub once, checks its SHA-256, and keeps each finished
  song as an Opus file.
- **Desktop app** (`apps/desktop`): a Tauri window that starts the server and opens the UI.
- **Shared logic** (`packages/core`): types, the queue, recommendations, lyrics parsing and the
  vocal remover's audio maths, used by both the UI and the server.

## Development

The repo is a Bun workspace: `packages/core` (shared logic), `apps/server` (Bun, Hono, SQLite),
`apps/ui` (React, Vite) and `apps/desktop` (Tauri).

```sh
bun dev            # server and UI together; open http://localhost:5173
bun lint
bun typecheck
bun run test
```

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## Status

Early: version 0.1.0. The desktop app is built for Windows. A phone app may come later.

## Disclaimer

Looptone isn't affiliated with YouTube or Google. It's for personal use: you're responsible for
following YouTube's terms and the laws where you live.

## License

[AGPL-3.0](LICENSE). You can use, change and share Looptone freely. If you share a changed
version, or run one as a service other people use, you must publish your source code under the
same license.
