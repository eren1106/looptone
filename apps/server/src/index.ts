import { join } from "node:path";
// The app's one version number lives in the desktop app's config. It is read at build time, so the
// compiled server carries it too.
import desktop from "../../desktop/src-tauri/tauri.conf.json" with { type: "json" };
import { createApp } from "./app";
import { innertube, youtubeMusic } from "./catalog";
import { dataDir, openDatabase } from "./db";
import { createDownloads } from "./downloads";
import { createKaraoke, karaokeRoutes } from "./karaoke";
import { createLibrary } from "./library";
import { createLocalFiles } from "./local";
import { createLyrics, lyricsRoutes } from "./lyrics";
import { createRecommender, recommendRoutes } from "./recommend";
import { createStats, statsRoutes } from "./stats";
import { createStreams, youtubeLoudness, ytDlp } from "./streams";
import { createTaste, tasteRoutes } from "./taste";
import { aboutRoutes, createTools, toolsRoutes } from "./tools";
import { serveUi } from "./ui";

const port = Number(process.env.LOOPTONE_PORT ?? 4517);
const databasePath = join(dataDir(), "looptone.db");
const db = openDatabase(databasePath);
const library = createLibrary(db);
const lyrics = createLyrics({ db, library, catalog: youtubeMusic });
// A downloaded song brings its lyrics, so they work offline.
const downloads = createDownloads({
  db,
  library,
  dir: join(dataDir(), "downloads"),
  onSaved: (id) => void lyrics.get(id),
});
const local = createLocalFiles({ db, library });
const app = createApp({
  catalog: youtubeMusic,
  streams: createStreams([ytDlp], Date.now, youtubeLoudness(innertube)),
  library,
  downloads,
  local,
});
app.route("/api", lyricsRoutes(lyrics));
const karaoke = createKaraoke({
  dir: join(dataDir(), "karaoke"),
  fileOf: (id) => downloads.file(id) ?? local.file(id),
});
app.route("/", karaokeRoutes(karaoke));
const taste = createTaste({ db, catalog: youtubeMusic });
app.route("/api", tasteRoutes(taste));
app.route("/api", toolsRoutes(createTools()));
app.route("/api", aboutRoutes({ version: desktop.version, dataDir: dataDir() }));
app.route(
  "/api",
  statsRoutes(createStats({ db, library, picked: () => taste.get()?.artists ?? [] })),
);
app.route(
  "/api",
  recommendRoutes(
    createRecommender({
      db,
      library,
      catalog: youtubeMusic,
      picked: () => taste.get()?.artists ?? [],
    }),
  ),
);
// The UI build. Run `bun run --filter @looptone/ui build` first; in development Vite serves the UI.
const uiDir = process.env.LOOPTONE_UI_DIR ?? join(import.meta.dir, "../../ui/dist");
serveUi(app, uiDir);

// Local only: the server never listens on other network interfaces.
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: app.fetch, idleTimeout: 0 });
console.log(`Looptone server on http://${server.hostname}:${server.port}`);
console.log(`Library: ${databasePath}`);
