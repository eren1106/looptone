import { join } from "node:path";
import { createApp } from "./app";
import { youtubeMusic } from "./catalog";
import { dataDir, openDatabase } from "./db";
import { createLibrary } from "./library";
import { createStreams, ytDlp } from "./streams";
import { serveUi } from "./ui";

const port = Number(process.env.LOOPTONE_PORT ?? 4517);
const databasePath = join(dataDir(), "looptone.db");
const library = createLibrary(openDatabase(databasePath));
const app = createApp({ catalog: youtubeMusic, streams: createStreams([ytDlp]), library });
// The UI build. Run `bun run --filter @looptone/ui build` first; in development Vite serves the UI.
const uiDir = process.env.LOOPTONE_UI_DIR ?? join(import.meta.dir, "../../ui/dist");
serveUi(app, uiDir);

// Local only: the server never listens on other network interfaces.
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: app.fetch, idleTimeout: 0 });
console.log(`Looptone server on http://${server.hostname}:${server.port}`);
console.log(`Library: ${databasePath}`);
