// Spike 4: time an audio stream URL from youtubei.js (iOS client) against yt-dlp.
// Run: bun run stream-url.ts [videoId]
import { Innertube } from "youtubei.js";
import { $ } from "bun";

const id = process.argv[2] ?? "jNQXAC9IVRw";
const ms = (t: number) => `${(performance.now() - t).toFixed(0)} ms`;

let t = performance.now();
const yt = await Innertube.create({ retrieve_player: false });
console.log("create", ms(t));

for (let i = 0; i < 3; i++) {
  t = performance.now();
  const info = await yt.getBasicInfo(id, { client: "IOS" });
  const f = info.chooseFormat({ type: "audio", quality: "best" });
  const res = await fetch(f.url!, { headers: { Range: "bytes=0-1023" } });
  console.log("ios", i, ms(t), `itag=${f.itag}`, f.mime_type, `status=${res.status}`);
}

for (let i = 0; i < 3; i++) {
  t = performance.now();
  await $`yt-dlp --no-update -f bestaudio -g https://www.youtube.com/watch?v=${id}`.quiet();
  console.log("yt-dlp", i, ms(t));
}
