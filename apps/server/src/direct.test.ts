import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { VideoId } from "@looptone/core";
import { createDirect, type Format, pickFormat } from "./direct";
import { createStreams } from "./streams";
import { removeTemps, tempDir } from "./testing";

afterEach(removeTemps);

const id = "jNQXAC9IVRw" as VideoId;
const link = (name: string, ip = "203.0.113.1") =>
  `https://rr.googlevideo.test/${name}?expire=9999999999&ip=${ip}`;

const sound = (itag: number, more: Partial<Format> = {}): Format => ({
  itag,
  url: link(`sound${itag}`),
  mimeType: itag === 140 ? 'audio/mp4; codecs="mp4a.40.2"' : 'audio/webm; codecs="opus"',
  bitrate: itag * 500,
  loudnessDb: 3.5,
  ...more,
});
const picture = (itag: number, height: number, mimeType: string): Format => ({
  itag,
  url: link(`picture${itag}`),
  mimeType,
  height,
  bitrate: 1_000_000,
});
const H264 = 'video/mp4; codecs="avc1.4D401F"';

/** A YouTube that answers every player request with `answer`, and notes what it was asked. */
function youtube(answer: () => unknown, status = 200) {
  const asked: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    asked.push({
      url: String(url),
      headers: new Headers(init.headers),
      body: JSON.parse(String(init.body)),
    });
    return Response.json(answer(), { status });
  }) as unknown as typeof fetch;
  return { asked, direct: createDirect({ visitor: async () => "visitor-1", fetch: fakeFetch }) };
}
const offers = (...adaptiveFormats: Format[]) => ({
  playabilityStatus: { status: "OK" },
  streamingData: { adaptiveFormats },
});

test("the sound is the original Opus file, never a dub or an evened-out copy", () => {
  const formats = [
    sound(140),
    sound(251, { url: link("dub"), audioTrack: { audioIsDefault: false } }),
    sound(251, { url: link("evened-out"), isDrc: true }),
    sound(251, { audioTrack: { audioIsDefault: true } }),
    sound(250),
  ];
  expect(pickFormat(formats, "audio")?.url).toBe(link("sound251"));
  expect(pickFormat([sound(249), sound(140), sound(250)], "audio")?.itag).toBe(140);
  expect(pickFormat([sound(249), sound(250)], "audio")?.itag).toBe(250);
  // A file with no plain link can't be played.
  expect(pickFormat([{ itag: 251, mimeType: "audio/webm" }], "audio")).toBeUndefined();
});

test("the picture is H.264 at up to 720p, else the sharpest there is", () => {
  const av1 = picture(398, 720, 'video/mp4; codecs="av01.0.05M.08"');
  const vp9 = picture(247, 720, 'video/webm; codecs="vp9"');
  const all = [
    picture(137, 1080, H264),
    av1,
    vp9,
    picture(136, 720, H264),
    picture(135, 480, H264),
  ];
  expect(pickFormat(all, "video")?.itag).toBe(136);
  expect(pickFormat([picture(137, 1080, H264), vp9], "video")?.itag).toBe(247);
  expect(pickFormat([picture(137, 1080, H264), sound(251)], "video")).toBeUndefined();
});

test("one request gives a song's link and its loudness", async () => {
  const { asked, direct } = youtube(() => offers(sound(251), picture(136, 720, H264)));
  const [url, loudness] = await Promise.all([direct.resolve(id, "audio"), direct.loudness(id)]);
  expect(url).toBe(link("sound251"));
  expect(loudness).toBe(3.5);
  expect(asked).toHaveLength(1);
  expect(asked[0]?.body.videoId).toBe(id);
  expect(asked[0]?.headers.get("x-goog-visitor-id")).toBe("visitor-1");
  expect(await direct.resolve(id, "video")).toBe(link("picture136"));
});

test("a song YouTube won't play, or gives no link for, says so", async () => {
  const unplayable = youtube(() => ({
    playabilityStatus: { status: "ERROR", reason: "This video is unavailable" },
  }));
  await expect(unplayable.direct.resolve(id, "audio")).rejects.toThrow("This video is unavailable");
  await expect(youtube(() => offers()).direct.resolve(id, "audio")).rejects.toThrow("no direct");
  await expect(youtube(() => ({}), 429).direct.resolve(id, "audio")).rejects.toThrow("429");
});

test("a refused link goes to yt-dlp on the same network, and is made again on a new one", async () => {
  let ip = "203.0.113.1";
  let n = 0;
  const { direct } = youtube(() => offers(sound(251, { url: link(`${++n}`, ip) })));
  const streams = createStreams([direct.resolve, async () => link("yt-dlp", ip)]);
  const next = async () => {
    streams.drop(id, (await streams.get(id)).url);
    return (await streams.get(id)).url;
  };
  expect((await streams.get(id)).url).toBe(link("1"));
  expect(await next()).toBe(link("yt-dlp"));
  // The song's next refusal starts over with a direct link.
  expect(await next()).toBe(link("3"));
  ip = "198.51.100.7";
  expect(await next()).toBe(link("4", ip));
});

/** A YouTube that serves `file` at most `atOnce` bytes per request, and refuses it from `cutAt` on. */
function serving(file: string, atOnce: number, cutAt = Number.POSITIVE_INFINITY) {
  const ranges: string[] = [];
  const fakeFetch = (async (_: string, init: RequestInit) => {
    if (init.method === "POST")
      return Response.json(offers(sound(251, { contentLength: `${file.length}` })));
    const range = new Headers(init.headers).get("range") ?? "";
    ranges.push(range);
    const from = Number(/^bytes=(\d+)-$/.exec(range)?.[1]);
    if (from >= cutAt) return new Response(null, { status: 403 });
    return new Response(file.slice(from, from + atOnce), { status: 206 });
  }) as unknown as typeof fetch;
  return { ranges, direct: createDirect({ visitor: async () => "", fetch: fakeFetch }) };
}

test("saving a song asks for the rest when YouTube stops partway", async () => {
  const { ranges, direct } = serving("0123456789", 4);
  const dir = tempDir();
  const percents: number[] = [];
  const name = await direct.save(id, dir, {
    signal: new AbortController().signal,
    onPercent: (p) => percents.push(p),
  });
  expect(name).toBe(`${id}.webm`);
  expect(readFileSync(join(dir, name), "utf8")).toBe("0123456789");
  expect(readdirSync(dir)).toEqual([name]);
  expect(ranges).toEqual(["bytes=0-", "bytes=4-", "bytes=8-"]);
  expect(percents).toEqual([40, 80, 100]);
});

test("a song that can't be saved whole is no saved song", async () => {
  const { direct } = serving("0123456789", 4, 8);
  const dir = tempDir();
  const options = { signal: new AbortController().signal, onPercent: () => {} };
  await expect(direct.save(id, dir, options)).rejects.toThrow("403");
  expect(readdirSync(dir)).toEqual([`${id}.part`]);
});
