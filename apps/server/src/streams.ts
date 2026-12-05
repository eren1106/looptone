import type { StreamUrl, VideoId } from "@looptone/core";
import { innertube } from "./catalog";

/** A way to get a direct audio URL. Throws when it cannot. */
export type Resolver = (videoId: VideoId) => Promise<string>;

/** Stop using a URL this long before YouTube's expiry, so that a song never starts on a dying URL. */
export const EXPIRY_MARGIN_MS = 5 * 60_000;

/** youtubei.js with the iOS client: about 0.1–0.2 s, a plain URL, no player script (Phase 0, spike 4). */
export const iosClient: Resolver = async (videoId) => {
  const info = await (await innertube()).getBasicInfo(videoId, { client: "IOS" });
  const url = info.chooseFormat({ type: "audio", quality: "best" }).url;
  if (!url) throw new Error(`iOS client gave no audio URL for ${videoId}`);
  return url;
};

/** yt-dlp: about 2–4 s. The fallback when the iOS client fails. */
export const ytDlp: Resolver = async (videoId) => {
  const bin = process.env.LOOPTONE_YTDLP ?? "yt-dlp";
  const proc = Bun.spawn(
    [
      bin,
      "--no-update",
      "--no-playlist",
      "-f",
      "bestaudio",
      "-g",
      `https://www.youtube.com/watch?v=${videoId}`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const url = out.trim().split("\n")[0];
  if (code !== 0 || !url)
    throw new Error(`yt-dlp failed for ${videoId}: ${err.trim().slice(0, 300)}`);
  return url;
};

/** Read the expiry from the URL's `expire` value (seconds). Unknown expiry counts as 1 hour. */
export function expiresAt(url: string, now: number): number {
  const expire = Number(new URL(url).searchParams.get("expire"));
  return Number.isFinite(expire) && expire > 0 ? expire * 1000 : now + 3_600_000;
}

/** Stream URLs in memory only, reused until shortly before they expire. */
export function createStreams(resolvers: Resolver[], now: () => number = Date.now) {
  const cache = new Map<VideoId, StreamUrl>();
  const pending = new Map<VideoId, Promise<StreamUrl>>();

  async function resolve(videoId: VideoId): Promise<StreamUrl> {
    const errors: string[] = [];
    for (const resolver of resolvers) {
      try {
        const url = await resolver(videoId);
        return { videoId, url, expiresAt: expiresAt(url, now()) };
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    throw new Error(`No stream URL for ${videoId}: ${errors.join(" | ")}`);
  }

  return {
    get(videoId: VideoId): Promise<StreamUrl> {
      const hit = cache.get(videoId);
      if (hit && hit.expiresAt - EXPIRY_MARGIN_MS > now()) return Promise.resolve(hit);
      const inFlight = pending.get(videoId);
      if (inFlight) return inFlight;
      const job = resolve(videoId)
        .then((stream) => {
          cache.set(videoId, stream);
          return stream;
        })
        .finally(() => pending.delete(videoId));
      pending.set(videoId, job);
      return job;
    },
    /** Forget a URL that YouTube refused, so that the next get makes a new one. */
    drop(videoId: VideoId): void {
      cache.delete(videoId);
    },
  };
}

export type Streams = ReturnType<typeof createStreams>;
