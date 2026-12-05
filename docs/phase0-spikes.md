# Phase 0 spike results

Measured on 2026-12-05 on one Windows 11 machine, on a home connection with
IPv4 and IPv6. Versions: youtubei.js 18.3.0, yt-dlp 2026.08.19 (run with
`--no-update`), Bun 1.2.18. The scripts are in `spikes/`. Run them again with
`bun install` and then `bun run <script> [videoId]` in that folder.

Test videos: `jNQXAC9IVRw` (a short talking video) and `dQw4w9WgXcQ` (a music
video).

## 1 and 2. Playback and Web Audio in Tauri's webview

Script: `spikes/webview-audio.ts`, with the small `wry` program in
`spikes/webview-audio/`. Tauri draws its window with `wry` on WebView2, so this
tests the same engine (WebView2 158) without a Tauri project. The page plays
3 s of each case through `MediaElementSource → analyser → gain 0.5 → analyser
→ gain 0`, so nothing is heard. Measured 2026-12-05:

| Case | Plays | Peak before gain | Peak after gain 0.5 |
| --- | --- | --- | --- |
| Page and `/stream` on one origin | yes | 0.912 | 0.456 |
| Different origins, `crossorigin` + CORS header | yes | 0.912 | 0.456 |
| Different origins, no CORS | yes | 0 | 0 |

Result: the proxied URL plays, and Web Audio works on it, but only when the
audio is same-origin or CORS-approved. Without CORS, the audio plays and Web
Audio hears silence.

Decision: the desktop window loads the UI from the Looptone server itself
(`http://127.0.0.1:<port>`), so the page and `/stream` share one origin. This
also matches the Phase 5 web mode, where the server serves the UI build.

The spike passes `--autoplay-policy=no-user-gesture-required` because it has
no click. The real app plays after a click or a key press.

## 3. The URL and a different IP address

Script: `spikes/ip-bind.ts`.

- The URL's `ip=` value is this machine's public IPv6 address.
- A fetch over IPv4, from public address 161.142.151.84, still returns
  `206 Partial Content`. This is true for the URLs from youtubei.js and from
  yt-dlp.
- Every URL expires 6.00 hours after it is made (the `expire=` value).

Result: the URL is **not** strictly bound to the address in `ip=`. Limit of
this test: both addresses belong to the same home connection and the same
provider. I did not test a URL from a different network. So the server must
still not hand out raw URLs to other devices (Phase 5 keeps the proxy).

## 4. Time to get one stream URL

Script: `spikes/stream-url.ts`. For each URL it checks a 1 KiB range, the
whole file (`bytes=0-`, what an `<audio>` element asks for), and 1 MiB at the
2 MiB mark.

| Way | Time per URL | 1 KiB | Whole file | 1 MiB at 2 MiB |
| --- | --- | --- | --- | --- |
| youtubei.js, iOS client | 0.1–0.2 s | 206 | **403** | **403** |
| yt-dlp `-f bestaudio -g` | 2.3–4.1 s | 206 | 206 | 206 |

- The iOS client URL serves only the first ~1.1 MB of a song (measured by
  binary search on one song: about 1,131,094 bytes). Every range past that
  answers 403. The likely cause is the missing PO token. That is an inference
  from the yt-dlp PO Token Guide, not tested.
- The other youtubei.js clients failed outright for these videos:
  - `WEB` and `ANDROID`: "No valid URL to decipher".
  - `TV` and `YTMUSIC`: "Streaming data not available".

Result: use yt-dlp for every stream URL. The first song waits 2–4 s. The UI
gets the URLs of the next 2 songs ahead of time, so later songs start without
that wait.

### Correction

The first version of this spike checked only a 1 KiB range. On that check the
iOS client passed, and the plan made it the fast path. In the app, every
song then failed: the browser's whole-file request got 403, and the UI stopped
after 3 failed songs. The spike now checks the whole file.
