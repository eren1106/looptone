import { createApp } from "./app";
import { youtubeMusic } from "./catalog";
import { createStreams, iosClient, ytDlp } from "./streams";

const port = Number(process.env.LOOPTONE_PORT ?? 4517);
const app = createApp({ catalog: youtubeMusic, streams: createStreams([iosClient, ytDlp]) });

// Local only: the server never listens on other network interfaces.
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: app.fetch, idleTimeout: 0 });
console.log(`Looptone server on http://${server.hostname}:${server.port}`);
