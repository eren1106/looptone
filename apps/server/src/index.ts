import { join } from "node:path";
import { createApp } from "./app";
import { youtubeMusic } from "./catalog";
import { dataDir, openDatabase } from "./db";
import { createLibrary } from "./library";
import { createStreams, ytDlp } from "./streams";

const port = Number(process.env.LOOPTONE_PORT ?? 4517);
const databasePath = join(dataDir(), "looptone.db");
const library = createLibrary(openDatabase(databasePath));
const app = createApp({ catalog: youtubeMusic, streams: createStreams([ytDlp]), library });

// Local only: the server never listens on other network interfaces.
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: app.fetch, idleTimeout: 0 });
console.log(`Looptone server on http://${server.hostname}:${server.port}`);
console.log(`Library: ${databasePath}`);
