import { expect, test } from "bun:test";
import type { VideoId } from "@looptone/core";
import * as fc from "fast-check";
import {
  createStreams,
  EXPIRY_MARGIN_MS,
  expiresAt,
  MAX_GUESSES,
  MAX_GUESSING,
  ytDlpCommand,
} from "./streams";

const id = "jNQXAC9IVRw" as VideoId;
const url = (expireSec: number, n = 1) =>
  `https://rr.googlevideo.com/videoplayback?expire=${expireSec}&n=${n}`;

test("expiresAt reads the expire value, or assumes 1 hour", () => {
  expect(expiresAt(url(2000), 0)).toBe(2_000_000);
  expect(expiresAt("https://x/y", 5)).toBe(3_600_005);
});

test("a cached URL is reused until 5 minutes before it expires", async () => {
  let calls = 0;
  let now = 0;
  const streams = createStreams([async () => url(3600, ++calls)], () => now);
  await streams.get(id);
  now = 3_600_000 - EXPIRY_MARGIN_MS - 1;
  expect((await streams.get(id)).url).toBe(url(3600, 1));
  now += 2;
  expect((await streams.get(id)).url).toBe(url(3600, 2));
});

test("two requests at the same time share one lookup", async () => {
  let calls = 0;
  const streams = createStreams([
    async () => {
      calls++;
      return url(9e9);
    },
  ]);
  await Promise.all([streams.get(id), streams.get(id)]);
  expect(calls).toBe(1);
});

test("the second resolver runs when the first fails, and both errors are reported", async () => {
  const fail = async () => {
    throw new Error("ios down");
  };
  expect((await createStreams([fail, async () => url(9e9)]).get(id)).url).toBe(url(9e9));
  expect(createStreams([fail, fail]).get(id)).rejects.toThrow("ios down | ios down");
});

test("drop forgets a URL", async () => {
  let calls = 0;
  const streams = createStreams([async () => url(9e9, ++calls)]);
  streams.drop(id, (await streams.get(id)).url);
  expect((await streams.get(id)).url).toBe(url(9e9, 2));
});

test("however many requests one refused URL fails, it is made again once", async () => {
  let calls = 0;
  const streams = createStreams([async () => url(9e9, ++calls)]);
  const refused = (await streams.get(id)).url;
  for (let i = 0; i < 3; i++) {
    streams.drop(id, refused);
    expect((await streams.get(id)).url).toBe(url(9e9, 2));
  }
  expect(calls).toBe(2);
});

/** Lookups the test finishes by hand, as `finish(index, ok)`. */
function byHand() {
  const running: { id: VideoId; end: (ok: boolean) => void }[] = [];
  const asked: VideoId[] = [];
  const streams = createStreams([
    (videoId) =>
      new Promise((resolve, reject) => {
        asked.push(videoId);
        const end = (ok: boolean) => (ok ? resolve(url(9e9)) : reject(new Error("mock failure")));
        running.push({ id: videoId, end });
      }),
  ]);
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const finish = async (at: number, ok: boolean) => {
    running.splice(at % running.length, 1)[0]?.end(ok);
    await settle();
  };
  return { streams, running, asked, finish, settle };
}
const video = (n: number) => `video_${String(n).padStart(5, "0")}` as VideoId;

test("a song really asked for never waits behind guesses", () => {
  const { streams, running } = byHand();
  for (let n = 0; n < 5; n++) streams.guess(video(n));
  expect(running).toHaveLength(MAX_GUESSING);
  void streams.get(video(9));
  expect(running.at(-1)?.id).toBe(video(9));
});

test("guesses run a few at a time, end with the latest, and fail in silence", async () => {
  const step = fc.oneof(
    fc.record({ guess: fc.nat(8) }),
    fc.record({ finish: fc.nat(3), ok: fc.boolean() }),
  );
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 30 }), async (steps) => {
      const { streams, running, asked, finish, settle } = byHand();
      let latest: VideoId | null = null;
      for (const s of steps) {
        if ("guess" in s) {
          latest = video(s.guess);
          streams.guess(latest);
        } else if (running.length > 0) await finish(s.finish, s.ok);
        expect(running.length).toBeLessThanOrEqual(MAX_GUESSING);
      }
      const before = asked.length;
      // A guess behind songs already found starts a moment later.
      await settle();
      while (running.length > 0) await finish(0, true);
      // What was still waiting is all that was left to do, and the latest guess was looked up.
      expect(asked.length - before).toBeLessThanOrEqual(MAX_GUESSES);
      if (latest) expect(asked).toContain(latest);
    }),
  );
});

test("yt-dlp is the one on the PATH, or LOOPTONE_YTDLP after its prefix", () => {
  expect(ytDlpCommand(["-g", "x"], {})).toEqual(["yt-dlp", ["-g", "x"]]);
  const android = {
    LOOPTONE_YTDLP: "/lib/libpython.so",
    LOOPTONE_YTDLP_PREFIX: JSON.stringify(["/files/yt-dlp", "--js-runtimes", "quickjs:/lib/qjs"]),
  };
  expect(ytDlpCommand(["-g", "x"], android)).toEqual([
    "/lib/libpython.so",
    ["/files/yt-dlp", "--js-runtimes", "quickjs:/lib/qjs", "-g", "x"],
  ]);
  expect(() => ytDlpCommand([], { LOOPTONE_YTDLP_PREFIX: '{"a":1}' })).toThrow();
});
