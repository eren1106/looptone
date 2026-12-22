import { spawn } from "node:child_process";
import type { StreamUrl, VideoId } from "@looptone/core";
import type { Innertube } from "youtubei.js";

/** What a stream carries: a song's sound, or its picture alone for Now Playing's video. */
export type StreamKind = "audio" | "video";

/** A way to get a direct URL to a video's sound or picture. Throws when it cannot. */
export type Resolver = (videoId: VideoId, kind: StreamKind) => Promise<string>;

/** Stop using a URL this long before YouTube's expiry, so that a song never starts on a dying URL. */
export const EXPIRY_MARGIN_MS = 5 * 60_000;

/** Songs looked up at once on a guess. Each takes yt-dlp a few seconds of work. */
export const MAX_GUESSING = 2;
/** Guesses kept waiting. The user has moved on from older ones. */
export const MAX_GUESSES = 3;

export type YtDlpResult = { out: string; err: string; code: number };

/** `onLine` hears each line yt-dlp prints as it prints it; `signal` stops yt-dlp. */
export type YtDlpOptions = { onLine?: (line: string) => void; signal?: AbortSignal };

/** Run yt-dlp (LOOPTONE_YTDLP, else the one on the PATH) and collect what it prints. */
export function runYtDlp(args: string[], options: YtDlpOptions = {}): Promise<YtDlpResult> {
  return execYtDlp(["--no-update", ...args], options);
}

/**
 * The program to start for yt-dlp and its arguments: LOOPTONE_YTDLP, else the yt-dlp on the PATH.
 * LOOPTONE_YTDLP_PREFIX, a JSON list, goes before `args`. The Android app needs it: there yt-dlp
 * is a script that the bundled Python runs, with the bundled QuickJS as its JavaScript engine.
 */
export function ytDlpCommand(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): [string, string[]] {
  const prefix: unknown = env.LOOPTONE_YTDLP_PREFIX ? JSON.parse(env.LOOPTONE_YTDLP_PREFIX) : [];
  if (!Array.isArray(prefix) || !prefix.every((a) => typeof a === "string"))
    throw new Error("LOOPTONE_YTDLP_PREFIX must be a JSON list of strings");
  return [env.LOOPTONE_YTDLP ?? "yt-dlp", [...prefix, ...args]];
}

/** runYtDlp without its --no-update, for the one call that updates yt-dlp. */
export async function execYtDlp(args: string[], options: YtDlpOptions = {}): Promise<YtDlpResult> {
  const [bin, all] = ytDlpCommand(args);
  const proc = spawn(bin, all, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const stop = () => proc.kill();
  options.signal?.addEventListener("abort", stop, { once: true });
  try {
    // "error" comes when yt-dlp could not start at all, such as when it is not installed.
    const exited = new Promise<number>((resolve, reject) => {
      proc.once("error", reject);
      proc.once("close", (code) => resolve(code ?? 1));
    });
    const [out, err, code] = await Promise.all([
      readLines(proc.stdout, options.onLine),
      readLines(proc.stderr),
      exited,
    ]);
    return { out, err, code };
  } finally {
    options.signal?.removeEventListener("abort", stop);
  }
}

/** All the text of `stream`, handing each line to `onLine` as soon as it ends. */
async function readLines(
  stream: AsyncIterable<Uint8Array>,
  onLine?: (line: string) => void,
): Promise<string> {
  const decoder = new TextDecoder();
  let all = "";
  let rest = "";
  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true });
    all += text;
    if (!onLine) continue;
    const lines = (rest + text).split(/\r?\n|\r/);
    rest = lines.pop() ?? "";
    for (const line of lines) onLine(line);
  }
  all += decoder.decode();
  if (onLine && rest) onLine(rest);
  return all;
}

export type YtDlp = typeof runYtDlp;

/** The picture plays muted at cover size: 720p is plenty, and MP4 plays in every webview. */
const FORMATS: Record<StreamKind, string> = {
  audio: "bestaudio",
  video: "bestvideo[height<=720][ext=mp4]/bestvideo[height<=720]",
};

/**
 * yt-dlp: about 2–4 s per URL. The youtubei.js iOS client is faster, but its URLs serve only the
 * first ~1.1 MB of a song without a PO token, so it cannot play a whole song.
 */
export const ytDlp: Resolver = async (videoId, kind) => {
  const { out, err, code } = await runYtDlp([
    "--no-playlist",
    "-f",
    FORMATS[kind],
    "-g",
    `https://www.youtube.com/watch?v=${videoId}`,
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

/** A song's loudness in dB against YouTube's reference level (about -14 LUFS), or null if unknown. */
export type Loudness = (videoId: VideoId) => Promise<number | null>;

/**
 * The loudness YouTube's own player uses to even out volume. yt-dlp's JSON does not carry it, so
 * it comes from the InnerTube player response: about 100 ms. The Android client answers with
 * `loudness_db`; others give only `perceptual_loudness_db`, which is the same value minus 14.
 */
export const youtubeLoudness =
  (client: () => Promise<Innertube>): Loudness =>
  async (videoId) => {
    const info = await (await client()).getBasicInfo(videoId, { client: "ANDROID" });
    const audio = info.player_config?.audio_config;
    if (audio?.loudness_db !== undefined) return audio.loudness_db;
    if (audio?.perceptual_loudness_db !== undefined) return audio.perceptual_loudness_db + 14;
    return null;
  };

/** Stream URLs in memory only, reused until shortly before they expire. Loudness stays. */
export function createStreams(
  resolvers: Resolver[],
  now: () => number = Date.now,
  lookLoudness: Loudness = async () => null,
) {
  const cache = new Map<string, StreamUrl>();
  const pending = new Map<string, Promise<StreamUrl>>();
  const loudness = new Map<VideoId, Promise<number | null>>();

  /** Songs the user may play, the latest guess last. */
  const guesses: VideoId[] = [];
  let guessing = 0;

  async function resolve(videoId: VideoId, kind: StreamKind): Promise<StreamUrl> {
    const errors: string[] = [];
    for (const resolver of resolvers) {
      try {
        const url = await resolver(videoId, kind);
        return { videoId, url, expiresAt: expiresAt(url, now()) };
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    throw new Error(`No stream URL for ${videoId}: ${errors.join(" | ")}`);
  }

  function get(videoId: VideoId, kind: StreamKind = "audio"): Promise<StreamUrl> {
    const key = `${kind}:${videoId}`;
    const hit = cache.get(key);
    if (hit && hit.expiresAt - EXPIRY_MARGIN_MS > now()) return Promise.resolve(hit);
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    const job = resolve(videoId, kind)
      .then((stream) => {
        cache.set(key, stream);
        return stream;
      })
      .finally(() => pending.delete(key));
    pending.set(key, job);
    return job;
  }

  /** Look up the latest guesses first, a few at a time. */
  function lookUpGuesses(): void {
    while (guessing < MAX_GUESSING) {
      const id = guesses.pop();
      if (!id) return;
      guessing++;
      get(id)
        // Only a guess: if the user does play the song, playing it says what is wrong.
        .catch(() => {})
        .finally(() => {
          guessing--;
          lookUpGuesses();
        });
    }
  }

  return {
    get,
    /**
     * The user may play this song soon: get its URL now, so that it starts at once. Never holds up
     * a song that is really asked for, and drops old guesses rather than fall behind.
     */
    guess(videoId: VideoId): void {
      const waiting = guesses.indexOf(videoId);
      if (waiting >= 0) guesses.splice(waiting, 1);
      guesses.push(videoId);
      if (guesses.length > MAX_GUESSES) guesses.shift();
      lookUpGuesses();
    },
    /**
     * Forget a URL that YouTube refused, so that the next get makes a new one. Only that URL: two
     * requests can be refused at once, and the second must not throw away what the first just made.
     */
    drop(videoId: VideoId, url: string, kind: StreamKind = "audio"): void {
      const key = `${kind}:${videoId}`;
      if (cache.get(key)?.url === url) cache.delete(key);
    },
    /** Null when YouTube does not know or cannot be reached; a failure is asked again next time. */
    loudness(videoId: VideoId): Promise<number | null> {
      const known = loudness.get(videoId);
      if (known) return known;
      const job = lookLoudness(videoId).catch((e) => {
        loudness.delete(videoId);
        console.warn(`loudness ${videoId}:`, (e as Error).message);
        return null;
      });
      loudness.set(videoId, job);
      return job;
    },
  };
}

export type Streams = ReturnType<typeof createStreams>;
