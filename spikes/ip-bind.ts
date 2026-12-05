// Spike 3: does a stream URL work from an IP other than the one in its `ip=` value?
// The URL is bound to this machine's IPv6 address; curl -4 fetches it from the IPv4 address.
// Run: bun run ip-bind.ts [videoId]
import { Innertube } from "youtubei.js";
import { $ } from "bun";

const id = process.argv[2] ?? "jNQXAC9IVRw";
const yt = await Innertube.create({ retrieve_player: false });
const info = await yt.getBasicInfo(id, { client: "IOS" });
const ios = info.chooseFormat({ type: "audio", quality: "best" }).url!;
const dlp = (await $`yt-dlp --no-update -f bestaudio -g https://www.youtube.com/watch?v=${id}`.text()).trim();

console.log("public IPv4", (await $`curl -4 -s https://api.ipify.org`.text()).trim());
for (const [name, url] of [["ios", ios], ["yt-dlp", dlp]] as const) {
  const q = new URL(url).searchParams;
  const hours = ((Number(q.get("expire")) * 1000 - Date.now()) / 3.6e6).toFixed(2);
  console.log(name, "ip=", q.get("ip"), "expires in h:", hours);
  for (const family of ["-6", "-4"]) {
    const out = await $`curl ${family} -s -o /dev/null -w "%{http_code} %{remote_ip}" -r 0-1023 ${url}`.nothrow().text();
    console.log(" ", family, out.trim());
  }
}
