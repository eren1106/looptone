# Phase 0 spike results

Measured on 2026-12-05 on one Windows 11 machine, on a home connection with
IPv4 and IPv6. Versions: youtubei.js 18.3.0, yt-dlp 2026.08.19 (run with
`--no-update`), Bun 1.2.18. The scripts are in `spikes/`. Run them again with
`bun install` and then `bun run <script> [videoId]` in that folder.

Test videos: `jNQXAC9IVRw` (a short talking video) and `dQw4w9WgXcQ` (a music
video).

## 1. A proxied URL plays in a Tauri webview

Not run yet. This check needs a running server and a browser window.

## 2. Web Audio on the proxied audio is not muted

Not run yet. Same reason as spike 1.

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

Script: `spikes/stream-url.ts`. Each time includes the request for the URL
and a 1 KiB range fetch from it.

| Way | `jNQXAC9IVRw` | `dQw4w9WgXcQ` |
| --- | --- | --- |
| youtubei.js, iOS client | 104–141 ms | 167–204 ms |
| yt-dlp `-f bestaudio -g` | 2.3–2.7 s | 4.0–4.1 s |

- The iOS client returns a plain URL. It needs no player script and no
  JavaScript evaluator (`retrieve_player: false`).
- The iOS client gives itag 140, `audio/mp4; codecs="mp4a.40.2"` (AAC, about
  130 kbit/s). yt-dlp picks itag 251 (Opus in WebM).
- The other youtubei.js clients failed for these videos:
  - `WEB` and `ANDROID`: "No valid URL to decipher".
  - `TV` and `YTMUSIC`: "Streaming data not available".

Result: yt-dlp takes more than 2 s, so the plan's fast path applies. Use the
youtubei.js iOS client first. If it fails, fall back to yt-dlp. yt-dlp stays
the downloader and the fallback.

Risk: YouTube can change or block the iOS client at any time. The fallback
covers this, at 2–4 s per song.
