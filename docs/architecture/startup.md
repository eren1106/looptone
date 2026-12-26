# Starting fast

The app opens fast because of **deferred initialization**: it does only what the first screen needs,
and gets everything else ready in the background. The server it waits for is also small, and part
of the app itself.

## What happens when the Android app opens

1. The window shows "Starting Looptone…" from a page inside the app.
2. The UI is unpacked, but only after an install or an update.
3. The Rust server opens the library, and the window loads the UI from it.
4. Meanwhile yt-dlp is unpacked and, at most once a day, updated. Nothing on screen waits for it.

## The server is part of the app

The apps used to start a second program and wait until it answered: Bun on a computer, Node on a
phone. The server is now Rust code in the app's own process. The browser version runs the same
server on its own.

| On a computer, with the same library | Bun, separate | Rust, inside the app |
| --- | --- | --- |
| Server ready | 150 ms | 20 ms |
| Memory | 160 MB or more | About 10 MB |

**The cost:** running the browser version takes Rust as well as Bun, and the first start waits for
the server to be built.

## yt-dlp gets ready in the background

yt-dlp is only the backup for finding songs ([song-links.md](song-links.md)), but on a phone it has
to unpack Python first. The whole app used to wait for that.

The setup is now a **shared future**: it runs once, and whatever needs yt-dlp waits for that same
run. The rest of the server never does.

**The cost:** a song that needs yt-dlp in the first seconds after opening waits until it is ready.

The desktop app downloads yt-dlp instead: 20 seconds after its first start, or as soon as a song
needs it.

## Fewer files to copy and load

- **The UI is unpacked once.** A stamp file holds the time of the last install or update. While it
  matches, the copy is skipped.
- **Karaoke's engine is left out on Android.** Phones have no karaoke, and the engine was 28 MB to
  copy after every update.
- **UI files are cached for good.** The build puts a fingerprint of the content in each name under
  `assets/`, so a changed file has a new name and an old copy is never wrong. The webview can also
  keep the scripts compiled. `index.html`, which names those files, is checked every time.

## Not measured

The start on a phone, before and after. The times above are from a computer.

## Where the code is

| Part | File |
| --- | --- |
| Starting the server and showing the page | `apps/native/src-tauri/src/lib.rs` |
| Setting up yt-dlp in the background | `apps/native/plugin/src/lib.rs` |
| Making what needs yt-dlp wait | `apps/native/server/src/ytdlp.rs` |
| Unpacking the UI on Android | `ServerPlugin.kt` in `apps/native/plugin/android` |
| Unpacking and updating yt-dlp on Android | `YtDlp.kt`, beside it |
| Caching the UI files | `apps/native/server/src/files.rs` |
| Leaving out karaoke's engine | `apps/native/scripts/tauri.ts` |
