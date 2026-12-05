# Looptone: open-source music player — build plan

## Goal

Build an original, open-source music player for desktop and web. It plays
music from YouTube Music by streaming it directly. The user can download songs
for offline play when they choose to. Mobile comes later.

"Looptone" is the chosen name. On 2026-12-03 GitHub had one empty repository
with this name (0 stars), and the npm name was free.

## Rules for this project

- Present Looptone as an original open-source player. Do not name or compare it to
  any commercial streaming service. Do not copy their feature names.
- Self-hosted only. Each user runs their own copy. Never build it as a public
  hosted service.
- No accounts and no sign-in. The library and listening history stay on the
  user's device.
- The project lives in `C:\Users\User\Documents\Programming\SIDE PROJECTS\looptone`.

## Decisions already made

| Topic | Decision |
| --- | --- |
| Desktop shell | Tauri 2. It also builds iOS and Android later. Electron has no mobile build. |
| Language | TypeScript for the server, the UI and the shared logic. |
| Backend | One local server (Bun + Hono). Desktop runs it as a Tauri sidecar. The web version self-hosts the same server. |
| Music catalog | youtubei.js, YouTube Music endpoints: search, artist, album, "up next", charts. |
| Stream URL | yt-dlp gets the direct audio URL (`-f bestaudio -g`, about 2–4 s). The URLs of the next 2 songs are fetched ahead of time. Nothing goes to disk. The youtubei.js iOS client is faster but serves only the first ~1.1 MB (Phase 0, spike 4). |
| Audio path | The server proxies the audio to the UI from `localhost`. |
| Offline | `yt-dlp -x` saves the song to the app's cache folder, only when the user taps Download. The song's lyrics are saved with it. |
| Storage | SQLite (`bun:sqlite`) on the server. |
| UI | React + Vite. |
| Lyrics | LRCLIB (free, no key). Match on title, artist and duration; LRCLIB accepts a length difference of up to 2 s. Send a User-Agent that names Looptone and its version, as LRCLIB requires. |
| First launch | A search box and a "popular right now" list. No setup steps, no artist picker, no import. |
| Playlist import | Paste a public YouTube or YouTube Music playlist link into the search box. It becomes a Looptone playlist. No separate import screen. |

### Why the server proxies the audio

- A stream URL is tied to the IP address that got it, so the same machine must
  get it and play it. This is an inference from the `ip=` part of the URL.
  Confirm it in phase 0.
- The Web Audio API mutes cross-origin audio that has no CORS headers. The
  equalizer, normalization and crossfade all need Web Audio. A `localhost`
  proxy fixes this.
- Desktop and web share one code path.

### Current yt-dlp requirements (checked 2026-12-03)

- For YouTube, yt-dlp now needs an external JavaScript runtime. Deno is the
  recommended one. Bundle Deno as a sidecar next to yt-dlp.
- Some YouTube clients need a PO token (a proof-of-origin token YouTube
  checks). YouTube now binds the token to the video ID. A provider plugin can
  get tokens automatically. Start without a plugin, and add one only if streams
  fail.
- Sources: [yt-dlp PO Token Guide](https://github.com/yt-dlp/yt-dlp/wiki/PO-Token-Guide),
  [yt-dlp now requires Deno](https://www.gigazine.net/gsc_news/en/20251113-yt-dlp-required-deno-javascript-runtime).

## Repository layout

```
looptone/
  packages/core/   types, queue logic, recommendation scoring, source ranking (pure, unit-tested)
  apps/server/     Bun + Hono: catalog, stream proxy, lyrics, library API, SQLite
  apps/ui/         React + Vite
  apps/desktop/    Tauri 2 shell; sidecars: server binary, yt-dlp, deno
```

`packages/core` has no input or output of its own. Everything that touches
the network or the disk lives in `apps/server`.

## Data shape

```ts
type VideoId = string & { readonly brand: "VideoId" };

type Track = {
  videoId: VideoId;
  title: string;
  artists: { id: string; name: string }[];
  album?: { id: string; name: string };
  durationMs: number;
  artworkUrl: string;
  kind: "official-audio" | "official-lyric-video" | "fan-lyric-video" | "music-video" | "live";
};

type StreamUrl = { videoId: VideoId; url: string; expiresAt: number };

type Playlist = {
  id: string;
  name: string;
  trackIds: VideoId[];
  importedFrom?: { youtubePlaylistId: string; importedAt: number };
};

type Play = { videoId: VideoId; playedAt: number; msListened: number };

type Feedback = { videoId: VideoId; kind: "like" | "dislike" | "hide"; at: number };
```

- `Track` never changes. `StreamUrl` expires every few hours. Keep them apart.
- Keep `StreamUrl` in memory only, and reuse it until `expiresAt`.
- The `Play` table feeds every stats and recommendation feature.

### SQLite tables

`tracks`, `artists`, `track_artists`, `albums`, `playlists`,
`playlist_tracks (playlist_id, position, video_id)`, `plays`, `feedback`,
`downloads (video_id, path, bytes, saved_at)`, `settings`.

## Choosing one upload per song (source ladder)

YouTube has many uploads of one song. Pick one in this order:

1. Official audio track (YouTube Music "song" result, from the artist's "Topic" channel).
2. Official lyric video from the artist's channel.
3. Fan lyric video.
4. Official music video.
5. Live version.

Checks for every choice below option 1:

- The length must match the official song length within ±3 s.
- Reject titles that contain: sped up, slowed, nightcore, 8D, reverb, cover,
  karaoke, instrumental.
- If no official song exists, use the most common length in the top results
  as the expected length.

Use the ladder when a song has no official audio, when the chosen upload fails
or is blocked in the user's region, and when "up next" returns a video upload.
Merge duplicates that share artist and title once you ignore case and
punctuation. The Now Playing screen shows which upload plays, and lets the
user switch.

## Importing a YouTube playlist

The user pastes a playlist link into the search box. There is no separate
import screen, and first launch does not ask for an import.

1. **Detect the link.** The search box checks each paste for a YouTube or
   YouTube Music link with a `list=` value. Plain text stays a normal search.
2. **Read the song list.** youtubei.js reads the playlist: name, and each
   song's title, artists, length and video ID. Long playlists come in pages;
   read them all. Fallback: `yt-dlp --flat-playlist -J <link>`. This step
   reads text only and fetches no audio.
3. **Swap music videos for official audio.** For each entry that is not an
   official audio track, search for the official audio of the same artist
   and title. Use it when its length is within ±3 s of the entry. Otherwise
   keep the entry. This is the source ladder from the section above.
4. **Confirm.** Show the playlist name (editable), the song count, the total
   length, and how many uploads were swapped. One button: "Import as new
   playlist".
5. **Save.** Create the playlist with `importedFrom` set. Songs that are
   already in the library are not stored twice. Each imported song counts as
   a weak "like" signal (+1) for recommendations, so a new user gets useful
   suggestions on day one.

Limits:

- Public and unlisted playlists only. Private playlists need a YouTube
  sign-in, and Looptone has no sign-in. Show: "This playlist is private.
  Make it unlisted on YouTube, then paste the link again."
- Reject automatic mixes (IDs that start with `RD`) and the "Liked videos"
  list (`LL`). Explain why in one line.
- Skip deleted and region-blocked videos. Report how many were skipped.
- Import does not download anything. Songs stream when played, like any
  other song. The user can download the playlist afterwards.
- A song link (no `list=`) shows that one song with Play and
  "Add to playlist".

## Recommendation engine

1. **Signals and weights.** Like +3. Played to the end +1. Skipped in under
   30 s −2. "Not for me" −5. Older signals count less, using a 30-day half-life.
2. **Candidate sources.**
   - YouTube Music "up next" for a seed song. This is the best free source.
   - YouTube Music artist page: related artists.
   - Last.fm API (free key): similar tracks and similar artists.
3. **Ranking.** Score each candidate by how many liked songs point to it, and
   how strongly. Then:
   - Remove songs played recently or marked "Not for me".
   - Allow at most 2 songs per artist in one list.
   - Mix about 70% known artists with 30% new ones.
4. **New users.** With no history, Home shows the YouTube Music charts. Radio
   works from the first song. After about 20 plays, the weekly and daily mixes
   have enough data to start.

Put the scoring in `packages/core` as pure functions with unit tests.

## Phases

Each phase ends with a check against the real app, not only tests.

### Phase 0: Spikes (about 1 day)

Prove the risky parts before you build anything else. Write down each result.

1. `yt-dlp -g` gives a URL that plays through the server proxy in a Tauri
   webview.
2. The Web Audio API (a gain node) works on the proxied audio and is not muted.
3. The URL fails from a different IP address. This confirms the IP binding.
   Record how long the URL lasts.
4. Measure how long yt-dlp takes to get one URL. If it takes more than about
   2 s, test youtubei.js's own stream URLs as a fast path, with yt-dlp as the
   fallback.

**Done when:** all 4 results are written down, and the architecture still holds
or is changed to match.

### Phase 1: Play anything

- Set up the monorepo, linting, tests and CI.
- Server: search, artist, album, "up next", charts, and the stream proxy with
  Range support and a URL cache.
- UI: first-launch screen, sidebar, Home, Search, player bar, queue panel.
- Queue logic in `packages/core`: play, pause, seek, next, previous, shuffle,
  repeat, autoplay from "up next".
- Get the next 2 queue URLs ahead of time.
- Media keys and lock-screen controls through the Media Session API.

**Done when:** on a fresh install, you type a song, press Enter, and it plays.
The next song starts by itself.

### Phase 2: Library

- Liked songs, playlists (create, rename, reorder by drag), play history,
  recently played.
- Import a YouTube playlist by pasting its link into the search box (see
  "Importing a YouTube playlist").
- Offline downloads with the state shown on each song. Downloaded songs play
  with no network.
- Local music files: scan a folder and read the tags (`music-metadata`).

**Done when:** you like, save and download songs, restart the app, and
everything is still there. Downloaded songs play offline. A pasted public
playlist link of 100 songs becomes a Looptone playlist in under 30 s, with
music videos swapped for official audio where the lengths match.

### Phase 3: Listening quality

- Gapless playback and crossfade (two audio elements, mixed with Web Audio).
- Volume normalization from YouTube's loudness value.
- 10-band equalizer.
- Now Playing screen with synced lyrics (LRCLIB). Click a line to jump to it.
- The 4 other lyrics states: plain text only, instrumental, no lyrics, and
  offline (see Screens, item 4).
- Upload picker (source ladder) on Now Playing.
- Sleep timer, mini player window, video toggle.

**Done when:** two songs in a row play with no gap. Lyrics stay in sync with
the song. A song without synced lyrics shows its plain text or a clear
message, never an empty panel. The equalizer changes the sound.

### Phase 4: Recommendations

- The engine from the section above.
- Surfaces:
  - Radio from any song.
  - Weekly discoveries: 30 songs you have never played, rebuilt every Monday.
  - Daily mixes grouped by similar artists.
  - New releases from followed and top artists, last 7 days.
  - Time-of-day mix from history by hour.
  - Shuffle with suggestions mixed in.
  - "Recommended songs" under each playlist.
- "Not for me" button on every suggested song.
- Year-in-review stats from the `plays` table.
- Optional: build a playlist from a text prompt with an LLM (the user brings
  their own key).

**Done when:** after a week of real listening, the weekly list has mostly
songs the owner likes and has not heard before. The owner judges this.

### Phase 5: Web and other devices

- Self-hosted web mode: the server serves the UI build. It listens on
  `localhost` by default. Access from the home network is opt-in. Never
  expose it to the public internet.
- Remote control: a phone opens the web UI on the home network and controls
  the desktop player over WebSocket.
- Group listening: one shared queue in a WebSocket room.

**Done when:** a phone on the same Wi-Fi controls playback on the desktop.

### Later

- Mobile app with Tauri 2. Risks to solve:
  - Background audio needs a native audio plugin.
  - Mobile needs another way to get stream URLs: youtubei.js on the phone, or
    the home server.
  - iOS is likely sideload-only. This is an inference about App Store rules,
    not checked. Android ships as an APK and on F-Droid.
- Podcasts from RSS feeds (Podcast Index API, free key).

### Not planned

- Lossless audio. YouTube audio is lossy (about 160 kbps Opus).
- Animated covers, audiobooks, concerts, voice DJ.
- Anything that needs accounts or a central server: collaborative playlists,
  friend activity, messages.

## UI design

The owner's goals for the experience: intuitive, minimalist, slick, modern,
empathy for the user, and the least effort.

### Rules the design follows

- **Palette:** pink `#FF4E6B`, red `#FF0436`, white `#FFFFFF`, almost-black
  `#191414`. App background `#0F0C0C`. Raised surfaces `#231D1D`, hover
  `#2C2525`. Secondary text `#B5ADAD`. Tertiary text `#8C8484`. Text and icons
  on pink are black (contrast 6.5:1; white on pink is only 3.2:1).
- **One accent:** pink marks only the main play button and active things (the
  playing song, an open panel, toggles that are on, the focus ring).
- **Red is for liked songs only:** the liked heart and the Liked songs tile.
- **Font:** Figtree (Google Fonts).
- **Least effort:**
  - `Ctrl K` opens search from anywhere.
  - In search, Enter plays the top result, Shift+Enter adds it to the queue,
    and Esc clears.
  - Home opens with a "pick up where you left off" card. One click resumes.
- **Empathy:**
  - Every suggested song says why it is there ("Fans of X play this").
  - "Not for me" sits on every suggestion.
  - A line on first launch says the library stays on the device.
- **Accessibility:** touch targets of 44 px or more. Real buttons, links and
  labels. Text contrast at least 4.5:1.

### Screens

Desktop and web screens are designed at 1440×900. Each one must also work at
phone width: the sidebar and the queue panel hide, and grids drop to one column.

1. **First launch.**
   - Logo at the top left.
   - In the centre: the heading "What do you want to hear?", a large search
     box, and one line: "Play your first song. Looptone learns what you like as
     you listen. No account and no sign-in."
   - Below: "Or start with what is popular right now", with 6 chart songs as
     tiles. Hover shows a pink play button.
   - Footer: a lock icon and "Your library and listening history stay on this
     device."
2. **Home.** A sidebar, the main area, a queue panel, and a player bar.
   - Sidebar (248 px): logo; Home, Search (shows `Ctrl K`), Library; then
     "Playlists" with a + button: Liked songs, Downloaded, then the user's
     playlists.
   - Main area: a search field that opens Search; a greeting ("Good
     evening"); a resume card with cover, "Pick up where you left off", title,
     artist, progress and a pink play button; a "Jump back in" grid of 6
     recent tiles; "Made for you" mix cards, each with one line on what is
     inside.
   - Queue panel (320 px, can close): Now playing; "Next from you" (remove on
     hover); an Autoplay toggle with suggested songs. Each suggestion has a
     "why" line and a "Not for me" button on hover.
   - Player bar (80 px): cover, title, artist and like on the left; shuffle,
     previous, play, next, repeat and progress in the centre; lyrics, queue
     toggle and volume on the right.
3. **Search.** Same sidebar and player bar. The queue panel is closed.
   - A large search box with a clear button.
   - A top result card with a pink play button and "Press Enter to play it".
   - A list of 4 songs. The first row is highlighted as the Enter target. A
     pill such as "+2 versions" marks songs with other uploads.
   - An Artists row.
   - Keyboard hints at the bottom: Enter plays, Shift+Enter adds to the queue,
     Esc clears.
   - A short message confirms each action ("Playing X", "Added X to your
     queue").
   - No results: "No songs match" plus the query, and "Check the spelling, or
     try the artist's name."
   - Pasted playlist link: the results area becomes an import card with a
     2×2 cover, the playlist name (editable), "42 songs · 2 h 51 min", the first
     5 songs, a line such as "We swapped 12 music videos for the official
     audio", and a pink "Import as new playlist" button. After import, a
     message offers "Open playlist".
   - Pasted song link: that one song as the top result, with Play and
     "Add to playlist".
   - Private playlist link: one line that says why it cannot be read, and how
     to fix it.
4. **Now playing and lyrics.** Full window. The background is a dark tint of
   the cover's colour.
   - A close button returns to the last screen.
   - Left: large cover, title, artist, like, download, and an upload chip
     ("Official audio") that opens the list of uploads.
   - Right: synced lyrics. The current line is large and white. Past lines are
     dim. Click a line to jump to it. A small credit: "Lyrics from LRCLIB".
   - The lyrics panel has 5 states, from what LRCLIB returns:
     - **Synced** (`syncedLyrics` is set): as above.
     - **Plain text only** (only `plainLyrics` is set): all lines in one
       readable column, with nothing highlighted, and the line "These lyrics
       aren't synced to the song."
     - **Instrumental** (`instrumental` is true): "Instrumental" and "No words
       in this one. Just listen."
     - **No lyrics** (LRCLIB answers 404 `TrackNotFound`): "No lyrics for this
       song yet" and "Looptone checks again the next time you play it."
       LRCLIB says it may fetch a missing song later, so the app asks again
       on the next play, at most once a day per song.
     - **Offline** (no connection, and the song is not downloaded): "Lyrics
       need a connection" and "Download a song and its lyrics come with it."
   - Player bar at the bottom.
5. **Mobile home (390×844, later phase).** Greeting, resume card, a 2-column
   recent grid, and a "Made for you" row that runs off the edge to show it
   scrolls. A mini player sits above the bottom tabs (Home, Search, Library),
   inside thumb reach. No fake status bar.
6. **Mobile now playing (later phase).** Close button (chevron down),
   "Playing from" plus the source, large cover, title, like, upload chip,
   progress, big controls (72 px play button), and a lyrics card that peeks up
   from the bottom.

Covers show the album artwork from YouTube Music. When none exists, show a
flat colour tile.

## Risks and open questions

- **Terms of service.** Looptone is self-hosted only and never runs as a public
  service. This keeps the practical risk low: no public service, no Google
  account to ban, and no content goes to other people. It does not make the app
  compliant. YouTube's terms still forbid downloading and stream ripping. The
  public repository carries the same small risk as other open-source YouTube
  clients.
- **YouTube changes break streaming.** Update yt-dlp from inside the app, and
  check for a new version at startup.
- **PO tokens** may become necessary for more clients.
- **Rate limits.** YouTube can slow down or challenge an IP address that sends
  many requests. One user on a home connection is unlikely to trigger this.
  This is an inference, not measured.
