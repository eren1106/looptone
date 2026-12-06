import { join } from "node:path";
import { createApp } from "./app";
import { innertube, youtubeMusic } from "./catalog";
import { dataDir, openDatabase } from "./db";
import { createDownloads } from "./downloads";
import { createHomeNetwork } from "./homeNetwork";
import { createLibrary } from "./library";
import { createLocalFiles } from "./local";
import { createLyrics, lyricsRoutes } from "./lyrics";
import { createRecommender, recommendRoutes } from "./recommend";
import { createRoom } from "./room";
import { createStreams, youtubeLoudness, ytDlp } from "./streams";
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
app.route("/api", recommendRoutes(createRecommender({ db, library, catalog: youtubeMusic })));

const room = createRoom();
const home = createHomeNetwork({
  db,
  port,
  websocket: room.websocket,
  devices: room.remotes,
  handle: (req, server) =>
    new URL(req.url).pathname === "/ws" ? room.upgrade(req, server) : app.fetch(req, server),
});
app.route("/api", home.routes);
// The UI build. Run `bun run --filter @looptone/ui build` first; in development Vite serves the UI.
const uiDir = process.env.LOOPTONE_UI_DIR ?? join(import.meta.dir, "../../ui/dist");
serveUi(app, uiDir);

// Always on 127.0.0.1. On the home network too only when the owner turns it on.
const server = home.start();
console.log(`Looptone server on http://${server.hostname}:${server.port}`);
console.log(`Library: ${databasePath}`);
