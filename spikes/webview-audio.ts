// Spikes 1 and 2: does proxied audio play in Tauri's webview (wry on WebView2), and does Web Audio
// hear it? In the desktop app the page origin differs from the server origin, so three cases:
//   same-origin:          page and /stream on one origin.
//   cross-origin + CORS:  /stream on another origin, <audio crossorigin>, server sends ACAO.
//   cross-origin no CORS: /stream on another origin, no CORS. Expect sound but a silent analyser.
// Audio goes through a gain of 0, so nothing plays out loud.
// Build first: cargo build --release --manifest-path webview-audio/Cargo.toml
// Run: bun run webview-audio.ts [videoId]   (opens a window for about 15 s, then closes it)
import { createApp } from "../apps/server/src/app";
import { youtubeMusic } from "../apps/server/src/catalog";
import { createStreams, ytDlp } from "../apps/server/src/streams";

const id = process.argv[2] ?? "jNQXAC9IVRw";
const app = createApp({ catalog: youtubeMusic, streams: createStreams([ytDlp]) });

const withCors = (res: Response) => {
  const h = new Headers(res.headers);
  h.set("access-control-allow-origin", "*");
  return new Response(res.body, { status: res.status, headers: h });
};
const streamCors = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (r) => withCors(await app.fetch(r)) });
const streamPlain = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });

const page = `<!doctype html><meta charset=utf-8><body style="background:#111;color:#eee;font:14px sans-serif"><pre id=log></pre><script>
const log = (m) => { document.getElementById("log").textContent += m + "\\n"; window.ipc.postMessage(m); };
window.onerror = (m) => log("ERROR " + m);
window.onunhandledrejection = (e) => log("REJECTION " + e.reason);
async function run(name, src, crossOrigin) {
  const audio = new Audio();
  if (crossOrigin) audio.crossOrigin = "anonymous";
  audio.src = src;
  const ctx = new AudioContext();
  const source = ctx.createMediaElementSource(audio);
  const before = ctx.createAnalyser(), half = ctx.createGain(), after = ctx.createAnalyser(), mute = ctx.createGain();
  half.gain.value = 0.5; mute.gain.value = 0;
  source.connect(before); before.connect(half); half.connect(after); after.connect(mute); mute.connect(ctx.destination);
  const out = { name, ctxState: "", played: null, error: null, currentTime: 0, peakBefore: 0, peakAfterHalfGain: 0 };
  log("start " + name);
  try { await Promise.race([audio.play(), new Promise((_, no) => setTimeout(() => no(new Error("play() did not settle in 8 s")), 8000))]); out.played = true; } catch (e) { out.played = false; out.error = String(e); }
  log("play settled " + name);
  await ctx.resume();
  out.ctxState = ctx.state;
  const buf = new Float32Array(2048);
  const peak = (a) => { a.getFloatTimeDomainData(buf); return buf.reduce((m, v) => Math.max(m, Math.abs(v)), 0); };
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    out.peakBefore = Math.max(out.peakBefore, peak(before));
    out.peakAfterHalfGain = Math.max(out.peakAfterHalfGain, peak(after));
  }
  out.currentTime = +audio.currentTime.toFixed(2);
  if (audio.error) out.error = "media error " + audio.error.code;
  audio.pause(); await ctx.close();
  log(JSON.stringify(out));
  return out;
}
(async () => {
  const results = [
    await run("same-origin", "/stream/${id}", false),
    await run("cross-origin + CORS", "${streamCors.url}stream/${id}", true),
    await run("cross-origin no CORS", "${streamPlain.url}stream/${id}", false),
  ];
  log(JSON.stringify({ userAgent: navigator.userAgent, results }));
  window.ipc.postMessage("DONE");
})();
</script>`;

const pageServer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (r) => (new URL(r.url).pathname === "/spike" ? new Response(page, { headers: { "content-type": "text/html" } }) : app.fetch(r)),
});

const exe = `${import.meta.dir}/webview-audio/target/release/webview-audio.exe`;
const child = Bun.spawn([exe, `${pageServer.url}spike`], { stdout: "pipe", stderr: "inherit" });
const timer = setTimeout(() => child.kill(), 60_000);
const output = await new Response(child.stdout).text();
clearTimeout(timer);
console.log("exit code", await child.exited, "stdout bytes", output.length);
for (const s of [pageServer, streamCors, streamPlain]) s.stop(true);

const lines = output.trim().split(/\r?\n/);
const final = lines.find((l) => l.startsWith('{"userAgent"'));
if (!final) console.log(lines.join("\n"));
const report = JSON.parse(final ?? "{}");
console.log("webview:", report.userAgent);
for (const r of report.results ?? []) console.log(JSON.stringify(r));
process.exit(0);
