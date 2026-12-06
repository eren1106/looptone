import { join } from "node:path";
import { createApp } from "./app";
import { innertube, youtubeMusic } from "./catalog";
import { dataDir, openDatabase } from "./db";
import { createDownloads } from "./downloads";
import { createLibrary } from "./library";
import { createLocalFiles } from "./local";
import { createLyrics, lyricsRoutes } from "./lyrics";
import { createRecommender, recommendRoutes } from "./recommend";
import { createRoom, type Device } from "./room";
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
// The UI build. Run `bun run --filter @looptone/ui build` first; in development Vite serves the UI.
const uiDir = process.env.LOOPTONE_UI_DIR ?? join(import.meta.dir, "../../ui/dist");
serveUi(app, uiDir);

const room = createRoom();

// Local only: the server never listens on other network interfaces.
const server = Bun.serve<Device>({
  hostname: "127.0.0.1",
  port,
  idleTimeout: 0,
  websocket: room.websocket,
  fetch: (req, server) =>
    new URL(req.url).pathname === "/ws" ? room.upgrade(req, server) : app.fetch(req, server),
});
console.log(`Looptone server on http://${server.hostname}:${server.port}`);
console.log(`Library: ${databasePath}`);
