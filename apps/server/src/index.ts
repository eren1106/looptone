import "./noIntl";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// The app's one version number lives in the Tauri app's config. It is read at build time, so the
// compiled server carries it too.
import tauriConfig from "../../native/src-tauri/tauri.conf.json" with { type: "json" };
import { createApp } from "./app";
import { innertube, youtubeMusic } from "./catalog";
import { dataDir, openDatabase } from "./db";
import { createDirect } from "./direct";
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
const direct = createDirect({
  visitor: async () => (await innertube()).session.context.client.visitorData ?? "",
});
// A downloaded song brings its lyrics, so they work offline.
const downloads = createDownloads({
  db,
  library,
  dir: join(dataDir(), "downloads"),
  saveDirect: direct.save,
  onSaved: (id) => void lyrics.get(id),
});
const local = createLocalFiles({ db, library });
const measured = youtubeLoudness(innertube);
const app = createApp({
  catalog: youtubeMusic,
  streams: createStreams([direct.resolve, ytDlp], Date.now, (id) =>
    direct.loudness(id).catch(() => measured(id)),
  ),
  library,
  downloads,
  local,
  token: process.env.LOOPTONE_TOKEN,
});
app.route("/api", lyricsRoutes(lyrics));
const karaoke = createKaraoke({ dir: join(dataDir(), "karaoke") });
app.route("/", karaokeRoutes(karaoke));
const taste = createTaste({ db, catalog: youtubeMusic });
app.route("/api", tasteRoutes(taste));
app.route("/api", toolsRoutes(createTools()));
app.route("/api", aboutRoutes({ version: tauriConfig.version, dataDir: dataDir() }));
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
const uiDir =
  process.env.LOOPTONE_UI_DIR ?? fileURLToPath(new URL("../../ui/dist", import.meta.url));
serveUi(app, uiDir);

// Local only: the server never listens on other network interfaces. Never time a connection out:
// a stream stays open as long as a song plays. Bun on desktop; Node in the Android app.
const hostname = "127.0.0.1";
if (process.versions.bun) {
  Bun.serve({ hostname, port, fetch: app.fetch, idleTimeout: 0 });
} else {
  const { serve } = await import("@hono/node-server");
  await new Promise<void>((resolve) =>
    serve({ hostname, port, fetch: app.fetch, serverOptions: { requestTimeout: 0 } }, () =>
      resolve(),
    ),
  );
}
console.log(`Looptone server on http://${hostname}:${port}`);
console.log(`Library: ${databasePath}`);
