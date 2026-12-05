// Spike 4: time an audio stream URL from youtubei.js (iOS client) against yt-dlp, and check that
// each URL serves the whole song. A small range alone proves nothing: the iOS URL serves only the
// first ~1.1 MB.
// Run: bun run stream-url.ts [videoId]
import { Innertube } from "youtubei.js";
import { $ } from "bun";

const id = process.argv[2] ?? "jNQXAC9IVRw";
const ms = (t: number) => `${(performance.now() - t).toFixed(0)} ms`;

/** Status of a 1 KiB range, of the whole file (what an <audio> element asks for), and of 1 MiB at 2 MiB. */
async function serves(url: string): Promise<string> {
  const status = async (range: string) => {
    const res = await fetch(url, { headers: { Range: range } });
    await res.body?.cancel();
    return res.status;
  };
  const small = await status("bytes=0-1023");
  const whole = await status("bytes=0-");
  const middle = await status("bytes=2097152-3145727");
  return `1KiB=${small} whole=${whole} at2MiB=${middle}`;
}

let t = performance.now();
const yt = await Innertube.create({ retrieve_player: false });
console.log("create", ms(t));

for (let i = 0; i < 3; i++) {
  t = performance.now();
  const info = await yt.getBasicInfo(id, { client: "IOS" });
  const f = info.chooseFormat({ type: "audio", quality: "best" });
  const url = f.url as string;
  console.log("ios", i, ms(t), `itag=${f.itag}`, f.mime_type, await serves(url));
}

for (let i = 0; i < 3; i++) {
  t = performance.now();
  const url = (await $`yt-dlp --no-update -f bestaudio -g https://www.youtube.com/watch?v=${id}`.text()).trim();
  console.log("yt-dlp", i, ms(t), await serves(url));
}
