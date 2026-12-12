# Android spike results

Measured on 2026-12-12 on one Android phone (arm64), on home Wi-Fi. Versions:
youtubedl-android 0.18.1 (bundles Python and QuickJS), yt-dlp 2026.12.06 (updated by the app
on start). The test app is in `spikes/android/stream-test/`; GitHub Actions builds it
(`.github/workflows/android-spikes.yml`).

Test videos: `jNQXAC9IVRw` (a 19 s talking video) and `dQw4w9WgXcQ` (a music video).

## 1. A stream URL that serves a whole song

The same checks as `spikes/stream-url.ts` on desktop (`docs/phase0-spikes.md`, spike 4): a
1 KiB range, the whole file (`bytes=0-`, read up to 3 MiB), and 1 MiB at the 2 MiB mark. Each
video twice.

| Video | yt-dlp `-f bestaudio -g` | 1 KiB | Whole file | 1 MiB at 2 MiB |
| --- | --- | --- | --- | --- |
| `jNQXAC9IVRw` | 22.1 s, 21.3 s | 206 | 206, read 246 KiB | 416 |
| `dQw4w9WgXcQ` | 22.1 s, 22.4 s | 206 | 206, read 3,079 KiB | 206 |

- The music video serves well past the ~1.1 MB where the youtubei.js iOS URLs stop.
- The talking video's whole file is 246 KiB, read to its end. Its 416 is a range past the end
  of a short file, not a refusal. The test app marked it FAIL; that verdict is wrong.
- Starting the library took 2.1 s, and updating yt-dlp 1.0 s.

Result: yt-dlp through youtubedl-android plays whole songs on a phone. Go.

Problem: about 22 s per URL, against 2.3–4.1 s on desktop. The second round is no faster, so
it is not a one-time start-up cost. Where the time goes is not measured yet: Python starting,
QuickJS (youtubedl-android issue #371 reports that its bundled QuickJS loads slowly) and
the network are the candidates. `yt-dlp -v` on the phone would show it. The server already
fetches the next 2 songs' URLs ahead of time, so mostly the first song and songs picked by
hand wait.

## 2 and 3. Node in the app, and playing with the screen off

Not run as separate tests: the owner asked for the real app, so these are checked inside it.
