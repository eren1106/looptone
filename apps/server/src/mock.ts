// The real server with a made-up library, for looking at the UI in a browser: no YouTube, no
// yt-dlp, and silent songs. It fills the folder it is given, so give it an empty one:
//   LOOPTONE_PORT=4518 LOOPTONE_DATA_DIR=<empty folder> bun apps/server/src/mock.ts
// LOOPTONE_MOCK_SONGS sets how many songs "Mock Long List" has.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Album,
  type AlbumSummary,
  type ArtistSummary,
  parseVideoId,
  type Track,
  type VideoId,
} from "@looptone/core";
import { createApp } from "./app";
import type { Catalog } from "./catalog";
import { openDatabase } from "./db";
import { createDownloads } from "./downloads";
import { createKaraoke, karaokeRoutes } from "./karaoke";
import { createLibrary } from "./library";
import { createLocalFiles } from "./local";
import { createLyrics, lyricsRoutes } from "./lyrics";
import { createRecommender, recommendRoutes } from "./recommend";
import { createStats, statsRoutes } from "./stats";
import { createStreams } from "./streams";
import { createTaste, tasteRoutes } from "./taste";
import { aboutRoutes, createTools, toolsRoutes } from "./tools";
import { serveUi } from "./ui";

const HOUR = 3_600_000;
const SONG_MS = 180_000;

// From one letter to far too long, in scripts of different widths: what a layout must survive.
const TITLES = [
  "Mock Song",
  "M",
  "Mock Song with a Title That Goes On Well Past the Edge of Any Card (Mock Remix) [Live]",
  "模擬歌曲",
  "MockSongWithoutASingleSpaceToBreakTheLineAnywhereAtAll",
  "모의 노래 그리고 아주 긴 제목",
];
const NAMES = [
  "Mock Artist",
  "Mock Artist and the Extremely Long Mock Orchestra of Mocktown",
  "模擬歌手",
];

const at = <T>(list: readonly T[], i: number) => list[i % list.length] as T;

const videoId = (n: number) => parseVideoId(`mock${String(n).padStart(7, "0")}`) as VideoId;
const artist = (n: number): ArtistSummary => ({
  id: `MOCKARTIST${n}`,
  name: n < NAMES.length ? at(NAMES, n) : `Mock Artist ${n}`,
  artworkUrl: "",
});
const albumOf = (n: number): AlbumSummary => ({
  id: `MOCKALBUM${n}`,
  title: `${at(TITLES, n)} Album`,
  subtitle: `Album • ${artist(n % 7).name}`,
  artworkUrl: "",
});
const song = (n: number): Track => ({
  id: videoId(n),
  title: `${at(TITLES, n)}${n < TITLES.length ? "" : ` ${n}`}`,
  artists: n % 5 === 4 ? [artist(n % 7), artist((n + 1) % 7)] : [artist(n % 7)],
  album: { id: albumOf(n % 9).id, name: albumOf(n % 9).title },
  durationMs: SONG_MS,
  artworkUrl: "",
  kind: "official-audio",
});
const songs = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => song(from + i));
const numberIn = (id: string) => Number(id.replace(/\D/g, ""));

const album = (id: string): Album => ({
  ...albumOf(numberIn(id)),
  artist: artist(numberIn(id) % 7).name,
  tracks: songs(numberIn(id) * 12, 12),
});

const catalog: Catalog = {
  search: async () => ({ songs: songs(0, 20), artists: [0, 1, 2, 3].map(artist), topArtist: null }),
  searchSongs: async () => songs(0, 20),
  artist: async (id) => ({
    ...artist(numberIn(id)),
    topSongs: songs(numberIn(id) * 10, 10),
    albums: [0, 1, 2, 3, 4, 5, 6].map(albumOf),
  }),
  album: async (id) => album(id),
  upNext: async (id) => songs(numberIn(id) + 1, 20),
  charts: async () => ({ trending: songs(40, 20), newReleases: [0, 1, 2, 3, 4, 5].map(albumOf) }),
  countryCharts: async () => ({
    trendingListId: "MOCKTRENDING",
    topArtists: Array.from({ length: 24 }, (_, n) => artist(n)),
  }),
  playlist: async () => ({ name: at(TITLES, 2), tracks: songs(60, 30), unavailable: 2 }),
  song: async (id) => song(numberIn(id)),
} satisfies Catalog;

/** Three minutes of silence, 8,000 one-byte samples a second. */
function silence(): Uint8Array<ArrayBuffer> {
  const rate = 8000;
  const samples = (SONG_MS / 1000) * rate;
  const wav = new Uint8Array(44 + samples).fill(128, 44);
  const view = new DataView(wav.buffer);
  const word = (offset: number, text: string) => wav.set(new TextEncoder().encode(text), offset);
  word(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  word(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  word(36, "data");
  view.setUint32(40, samples, true);
  return wav;
}
const SILENCE = silence();

/** YouTube's file server: any address is a silent song, in the parts asked for. */
const youtube = (async (_url: string | URL | Request, init?: RequestInit) => {
  const range = new Headers(init?.headers).get("range") ?? "";
  const [, from = "0", to = ""] = /bytes=(\d+)-(\d*)/.exec(range) ?? [];
  const end = to ? Math.min(Number(to), SILENCE.length - 1) : SILENCE.length - 1;
  return new Response(SILENCE.slice(Number(from), end + 1), {
    status: 206,
    headers: {
      "content-type": "audio/wav",
      "accept-ranges": "bytes",
      "content-range": `bytes ${from}-${end}/${SILENCE.length}`,
    },
  });
}) as typeof fetch;

const LYRICS = Array.from(
  { length: 40 },
  (_, i) =>
    `[${String(Math.floor(i / 15)).padStart(2, "0")}:${String((i * 4) % 60).padStart(2, "0")}.00]Mock lyric line ${i}${i % 4 ? "" : " that runs on for long enough to need a second line on any phone"}`,
).join("\n");
/** LRCLIB: the same words for every song. */
const lrclib = (async (url: string | URL | Request) => {
  const record = {
    id: 1,
    trackName: "Mock Song",
    artistName: "Mock Artist",
    duration: SONG_MS / 1000,
    instrumental: false,
    plainLyrics: "Mock",
    syncedLyrics: LYRICS,
  };
  return Response.json(String(url).includes("/search") ? [record] : record);
}) as typeof fetch;

/** How long yt-dlp takes to find a song. */
const LOOKUP_MS = 2500;

const port = Number(process.env.LOOPTONE_PORT ?? 4518);
const dir = process.env.LOOPTONE_DATA_DIR;
if (!dir || existsSync(join(dir, "looptone.db")))
  throw new Error("Set LOOPTONE_DATA_DIR to an empty folder: the mock library goes there");

const db = openDatabase(join(dir, "looptone.db"));
const library = createLibrary(db);
/** Every song looked up at YouTube, in order: a click, or a guess ahead of one. */
const lookups: { id: VideoId; at: number }[] = [];
const streams = createStreams([
  async (id) => {
    lookups.push({ id, at: Date.now() });
    await Bun.sleep(LOOKUP_MS);
    return `https://mock.invalid/${id}?expire=${Math.floor(Date.now() / 1000) + 6 * 3600}`;
  },
]);
const downloads = createDownloads({
  db,
  library,
  dir: join(dir, "downloads"),
  ytDlp: async (args) => {
    const out = args[args.indexOf("-o") + 1] ?? "";
    writeFileSync(out.replace("%(ext)s", "wav"), SILENCE);
    return { out: "", err: "", code: 0 };
  },
});
const local = createLocalFiles({ db, library });
const taste = createTaste({ db, catalog });
const picked = () => taste.get()?.artists ?? [];

taste.save({ languages: ["english"], artists: [0, 1, 2].map(artist) });
const now = Date.now();
songs(0, 30).forEach((track, i) => {
  library.like(track, now - i * HOUR);
});
const make = (name: string, tracks: Track[]) => library.createPlaylist({ name, tracks });
make("Mock Usual List", songs(5, 25));
make("Mock Empty List", []);
make("Mock Long List", songs(1000, Number(process.env.LOOPTONE_MOCK_SONGS ?? 200)));
for (let n = 0; n < 14; n++) make(`${at(TITLES, n)} ${n}`, songs(n * 3, n));
for (let n = 0; n < 400; n++)
  library.recordPlay(crypto.randomUUID(), {
    track: song((n * n) % 60),
    playedAt: now - n * 9 * HOUR,
    msListened: SONG_MS,
    positionMs: n === 0 ? 60_000 : SONG_MS,
    ended: n !== 0,
  });
downloads.request(songs(0, 12));
const music = join(dir, "music");
mkdirSync(music, { recursive: true });
for (let n = 0; n < 12; n++) writeFileSync(join(music, `${at(TITLES, n)} ${n}.wav`), SILENCE);
await local.setFolders([music]);

const app = createApp({
  catalog,
  streams,
  library,
  downloads,
  local,
  fetch: youtube,
});
app.route("/api", lyricsRoutes(createLyrics({ db, library, catalog, fetch: lrclib })));
app.route("/", karaokeRoutes(createKaraoke({ dir: join(dir, "karaoke") })));
app.route("/api", tasteRoutes(taste));
const ytDlp = async () => ({ out: "2026.01.01", err: "", code: 0 });
const github = (async () => Response.json({ tag_name: "2026.01.01" })) as unknown as typeof fetch;
app.route("/api", toolsRoutes(createTools({ ytDlp, fetch: github })));
app.route("/api", aboutRoutes({ version: "0.0.0", dataDir: dir }));
app.route("/api", statsRoutes(createStats({ db, library, picked })));
app.route("/api", recommendRoutes(createRecommender({ db, library, catalog, picked })));
// An empty page of the same origin: the checks open the app in frames inside it.
app.get("/mock/frames", (c) => c.html("<!doctype html><title>Looptone checks</title>"));
app.get("/mock/lookups", (c) => c.json(lookups));
serveUi(
  app,
  process.env.LOOPTONE_UI_DIR ?? fileURLToPath(new URL("../../ui/dist", import.meta.url)),
);
Bun.serve({ hostname: "127.0.0.1", port, fetch: app.fetch, idleTimeout: 0 });
console.log(`Mock server on http://127.0.0.1:${port}`);
