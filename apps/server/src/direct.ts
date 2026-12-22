// Song links straight from YouTube's player API: about 0.1 s, where starting yt-dlp takes 2–5 s on
// a computer and 22 s on a phone. YouTube gives its Vision Pro client plain links that serve the
// whole song, and the same answer carries the song's loudness. yt-dlp stays the backup, for the
// songs and networks this doesn't work on.
import { renameSync } from "node:fs";
import { join } from "node:path";
import type { VideoId } from "@looptone/core";
import { fileWriter } from "./files";
import {
  EXPIRY_MARGIN_MS,
  expiresAt,
  type Loudness,
  type Resolver,
  type StreamKind,
} from "./streams";

const PLAYER_URL = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
/** Long enough for a slow phone, short enough that yt-dlp still gets its turn. */
const TIMEOUT_MS = 6_000;

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
/** The app YouTube takes the request for. Its number goes in a header. */
const CLIENT_NUMBER = "101";
const CLIENT = {
  clientName: "VISIONOS",
  clientVersion: "1.02",
  deviceMake: "Apple",
  deviceModel: "RealityDevice17,1",
  osName: "visionOS",
  osVersion: "26.5.23O471",
  userAgent: USER_AGENT,
  hl: "en",
};

/** One file YouTube offers of a video: its sound or its picture. Every field may be missing. */
export type Format = {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  height?: number;
  contentLength?: string;
  loudnessDb?: number;
  /** A copy with its loud and quiet parts evened out. */
  isDrc?: boolean;
  /** Only on videos with dubs. The default one is the original. */
  audioTrack?: { audioIsDefault?: boolean };
};

type Answer = {
  playabilityStatus?: { status?: string; reason?: string };
  streamingData?: { adaptiveFormats?: Format[] };
};

/** The file with the highest `score`, or undefined when there is none. */
const best = (formats: readonly Format[], score: (f: Format) => number): Format | undefined =>
  formats.reduce<Format | undefined>((a, b) => (a && score(a) >= score(b) ? a : b), undefined);

/** Opus at about 130 kbps, then AAC at about 130 kbps: what yt-dlp's "bestaudio" picks as well. */
const SOUND_ITAGS = [140, 251];

/**
 * The file to play. For sound, the original one, never a dub or an evened-out copy. For the picture,
 * at most 720p, in MP4 if there is one, and in H.264 above all: every computer and phone has a chip
 * that decodes it.
 */
export function pickFormat(formats: readonly Format[], kind: StreamKind): Format | undefined {
  const usable = formats.filter((f) => f.url && f.mimeType?.startsWith(`${kind}/`));
  if (kind === "audio")
    return best(
      usable.filter((f) => !f.isDrc && f.audioTrack?.audioIsDefault !== false),
      (f) => SOUND_ITAGS.indexOf(f.itag ?? 0) * 1e9 + (f.bitrate ?? 0),
    );
  return best(
    usable.filter((f) => (f.height ?? Number.POSITIVE_INFINITY) <= 720),
    (f) =>
      (f.mimeType?.startsWith("video/mp4") ? 1e6 : 0) +
      (f.height ?? 0) * 10 +
      (f.mimeType?.includes("avc1") ? 1 : 0),
  );
}

/** The network address a link was made for. YouTube serves it to no other. */
const addressOf = (url: string): string | null => new URL(url).searchParams.get("ip");

/** Save a song's sound in the folder `into`. Answers with the name of the file. */
export type SaveSong = (
  videoId: VideoId,
  into: string,
  options: { signal: AbortSignal; onPercent: (percent: number) => void },
) => Promise<string>;

type Options = {
  /** The visitor id of the YouTube session. YouTube answers no player request without one. */
  visitor: () => Promise<string>;
  fetch?: typeof fetch;
  now?: () => number;
};

export function createDirect({ visitor, fetch: fetchFn = fetch, now = Date.now }: Options) {
  const asking = new Map<VideoId, Promise<Format[]>>();
  /** The last link made for each song's sound or picture. */
  const made = new Map<string, string>();

  async function request(videoId: VideoId): Promise<Format[]> {
    const visitorData = await visitor();
    const res = await fetchFn(PLAYER_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://www.youtube.com",
        "user-agent": USER_AGENT,
        "x-goog-visitor-id": visitorData,
        "x-youtube-client-name": CLIENT_NUMBER,
        "x-youtube-client-version": CLIENT.clientVersion,
      },
      body: JSON.stringify({
        context: { client: { ...CLIENT, visitorData } },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`YouTube answered ${res.status}`);
    const { playabilityStatus, streamingData } = (await res.json()) as Answer;
    if (playabilityStatus?.status !== "OK")
      throw new Error(`YouTube: ${playabilityStatus?.reason ?? "no reason given"}`);
    return streamingData?.adaptiveFormats ?? [];
  }

  /** What YouTube offers of a video. A song's sound and loudness are asked for together. */
  function formats(videoId: VideoId): Promise<Format[]> {
    const running = asking.get(videoId);
    if (running) return running;
    const job = request(videoId).finally(() => asking.delete(videoId));
    asking.set(videoId, job);
    return job;
  }

  /**
   * A link that needs no yt-dlp. Links are kept until they expire (streams.ts), so being asked again
   * before that means YouTube refused the last one. On a new network a new link is all it takes. On
   * the same network YouTube would refuse the new one too: this throws, and yt-dlp gets its turn.
   */
  const resolve: Resolver = async (videoId, kind) => {
    const url = pickFormat(await formats(videoId), kind)?.url;
    if (!url) throw new Error("YouTube gave no direct link");
    const key = `${kind}:${videoId}`;
    const last = made.get(key);
    made.delete(key);
    if (
      last &&
      expiresAt(last, now()) - EXPIRY_MARGIN_MS > now() &&
      addressOf(last) === addressOf(url)
    )
      throw new Error("YouTube refused its direct link");
    made.set(key, url);
    return url;
  };

  const loudness: Loudness = async (videoId) =>
    pickFormat(await formats(videoId), "audio")?.loudnessDb ?? null;

  /**
   * Save a song's sound in the folder `into`, as YouTube serves it. When YouTube stops partway, it is
   * asked for the rest. Throws when the whole file can't be had.
   */
  const save: SaveSong = async (videoId, into, { signal, onPercent }) => {
    const format = pickFormat(await formats(videoId), "audio");
    const size = Number(format?.contentLength);
    if (!format?.url || !(size > 0)) throw new Error("YouTube gave no direct link");
    // Named like a half file of yt-dlp's until it is whole.
    const partial = join(into, `${videoId}.part`);
    const writer = fileWriter(partial);
    let saved = 0;
    try {
      while (saved < size) {
        const before = saved;
        const headers = { range: `bytes=${saved}-` };
        const res = await fetchFn(format.url, { headers, signal });
        if (res.status !== 206 || !res.body) throw new Error(`YouTube answered ${res.status}`);
        for await (const chunk of res.body) {
          await writer.write(chunk);
          saved += chunk.byteLength;
          onPercent(Math.min(100, Math.floor((saved / size) * 100)));
        }
        if (saved === before) throw new Error("YouTube stopped sending the song");
      }
    } finally {
      await writer.end();
    }
    const name = `${videoId}.${format.mimeType?.startsWith("audio/mp4") ? "m4a" : "webm"}`;
    renameSync(partial, join(into, name));
    return name;
  };

  return { resolve, loudness, save };
}
