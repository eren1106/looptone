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
  <img src="docs/screenshots/home-desktop.png" alt="Looptone's Home on desktop, with the queue open" width="74%" />
  &nbsp;
  <img src="docs/screenshots/home-mobile.png" alt="Looptone's Home on a phone-sized screen" width="22%" />
</p>

## Features

- **Search anything**, or paste a playlist link to import it.
- **A Home built from your listening**: mixes, songs new to you, new releases, and what's popular
  in the languages you pick.
- **Likes and playlists stay on your computer.** No account, no sign-in.
- **Downloads** for offline listening, with their lyrics, plus your own music folder.
- **Synced lyrics**, with the song's video beside them.
- **Crossfade, an equalizer, volume levelling** and a sleep timer.
- **A mini player** on desktop, and a layout that fits phone-sized screens.
- **Your year in music**: what you played most.

## Screenshots

**Synced lyrics**

<p align="center">
  <img src="docs/screenshots/lyrics-desktop.png" alt="Now Playing on desktop: the cover beside synced lyrics" width="74%" />
  &nbsp;
  <img src="docs/screenshots/lyrics-mobile.png" alt="Now Playing on a phone-sized screen: synced lyrics" width="22%" />
</p>

**Playlists**

<p align="center">
  <img src="docs/screenshots/playlist-desktop.png" alt="A playlist on desktop with a song playing" width="74%" />
  &nbsp;
  <img src="docs/screenshots/playlist-mobile.png" alt="A playlist on a phone-sized screen with the mini player" width="22%" />
</p>

## Run it

You need:

- [Bun](https://bun.sh) 1.2 or newer
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) on your PATH, and [Deno](https://deno.com), which
  yt-dlp uses for YouTube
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
bun run desktop:build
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

## How it works

- The server finds songs, artists, albums and charts with
  [youtubei.js](https://github.com/LuanRT/YouTube.js).
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) gets the audio, which plays through your own server.
  It also searches when youtubei.js can't.
- Downloaded songs and your own music folder play from disk.
- Lyrics come from [LRCLIB](https://lrclib.net).

## Development

The repo is a Bun workspace: `packages/core` (shared logic), `apps/server` (Bun, Hono, SQLite),
`apps/ui` (React, Vite) and `apps/desktop` (Tauri).

```sh
bun run --cwd apps/server start   # the server, on port 4517
bun run --cwd apps/ui dev         # the UI with live reload, on port 5173
bun run lint
bun run typecheck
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
