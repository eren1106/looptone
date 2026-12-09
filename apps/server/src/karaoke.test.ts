import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { KARAOKE_MODEL, type LocalId, type Track, type VideoId } from "@looptone/core";
import { createKaraoke, karaokeRoutes } from "./karaoke";
import { removeTemps, tempDir, until } from "./testing";

afterEach(removeTemps);

const SONG = "video_00001" as VideoId;
const OTHER = "video_00002" as VideoId;
const MODEL = new TextEncoder().encode("mock model bytes");
const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const OGG = new TextEncoder().encode("OggS mock instrumental");

/** A fake GitHub: the test lets the model through in two parts, or answers with an error. */
function fakeGithub() {
  let send: ((chunk: Uint8Array) => void) | null = null;
  let end: (() => void) | null = null;
  let status = 200;
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    if (status !== 200) return new Response("no", { status });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        send = (chunk) => controller.enqueue(chunk);
        end = () => controller.close();
        init?.signal?.addEventListener("abort", () => controller.error(new Error("aborted")));
      },
    });
    return new Response(body, { headers: { "content-length": `${MODEL.length}` } });
  }) as unknown as typeof fetch;
  return {
    fetchFn,
    answer: (code: number) => {
      status = code;
    },
    half: () => send?.(MODEL.subarray(0, 8)),
    rest: () => {
      send?.(MODEL.subarray(8));
      end?.();
    },
  };
}

function setUp(model: Uint8Array = MODEL) {
  const dir = join(tempDir(), "karaoke");
  const github = fakeGithub();
  const karaoke = createKaraoke({
    dir,
    fetch: github.fetchFn,
    model: { url: "https://example.test/model.onnx", sha256: sha256(model) },
  });
  return { dir, github, karaoke };
}

const body = (bytes: Uint8Array) => new Response(bytes).body as ReadableStream<Uint8Array>;

describe("karaoke setup", () => {
  test("nothing is downloaded until asked", () => {
    const { karaoke } = setUp();
    expect(karaoke.setup()).toEqual({ model: { state: "missing" }, songs: 0, bytes: 0 });
    expect(karaoke.modelFile()).toBeNull();
  });

  test("the model downloads with its progress, then is ready", async () => {
    const { karaoke, github } = setUp();
    karaoke.downloadModel();
    expect(karaoke.setup().model).toEqual({ state: "downloading", percent: 0 });
    await until(() => true);
    github.half();
    await until(() => {
      const model = karaoke.setup().model;
      return model.state === "downloading" && model.percent === 50;
    });
    github.rest();
    await until(() => karaoke.setup().model.state === "ready");
    expect(await Bun.file(karaoke.modelFile() ?? "").text()).toBe("mock model bytes");
  });

  test("a file that isn't the expected one is thrown away", async () => {
    const { karaoke, github, dir } = setUp(new TextEncoder().encode("another file"));
    karaoke.downloadModel();
    await until(() => true);
    github.rest();
    await until(() => karaoke.setup().model.state === "failed");
    expect(karaoke.setup().model).toEqual({
      state: "failed",
      reason: "The downloaded model isn't the expected file, so it was thrown away.",
    });
    expect(existsSync(join(dir, "models", KARAOKE_MODEL))).toBe(false);
    expect(readdirSync(join(dir, ".work"))).toEqual([]);
  });

  test("a refused download says so, and can be tried again", async () => {
    const { karaoke, github } = setUp();
    github.answer(404);
    karaoke.downloadModel();
    await until(() => karaoke.setup().model.state === "failed");
    expect(karaoke.setup().model).toEqual({
      state: "failed",
      reason: "The download failed: the server answered 404.",
    });
    github.answer(200);
    karaoke.downloadModel();
    expect(karaoke.setup().model.state).toBe("downloading");
  });

  test("removing stops a download and deletes the model and every song", async () => {
    const { karaoke, github } = setUp();
    karaoke.downloadModel();
    await until(() => true);
    github.half();
    karaoke.removeAll();
    expect(karaoke.setup().model).toEqual({ state: "missing" });

    karaoke.downloadModel();
    await until(() => true);
    github.half();
    github.rest();
    await until(() => karaoke.setup().model.state === "ready");
    await karaoke.save(SONG, body(OGG));
    karaoke.removeAll();
    expect(karaoke.setup()).toEqual({ model: { state: "missing" }, songs: 0, bytes: 0 });
  });
});

describe("karaoke songs", () => {
  test("a saved instrumental is ready and counted", async () => {
    const { karaoke } = setUp();
    expect(karaoke.songs([SONG, OTHER])).toEqual({});
    expect(await karaoke.save(SONG, body(OGG))).toBeNull();
    expect(karaoke.songs([SONG, OTHER])).toEqual({ [SONG]: { state: "ready" } });
    expect(await Bun.file(karaoke.file(SONG) ?? "").text()).toBe("OggS mock instrumental");
    expect(karaoke.setup()).toMatchObject({ songs: 1, bytes: OGG.length });
  });

  test("a local song's id makes a file name Windows allows", async () => {
    const { karaoke } = setUp();
    await karaoke.save("local:0123456789abcdef" as LocalId, body(OGG));
    expect(karaoke.file("local:0123456789abcdef" as LocalId)).toEndWith(
      "local-0123456789abcdef.ogg",
    );
  });

  test("what isn't an Ogg file is refused and leaves nothing", async () => {
    const { karaoke, dir } = setUp();
    expect(await karaoke.save(SONG, body(new TextEncoder().encode("<html>")))).toBe(
      "This isn't an Ogg file.",
    );
    expect(karaoke.file(SONG)).toBeNull();
    expect(readdirSync(join(dir, ".work"))).toEqual([]);
  });

  test("clearing deletes the songs and keeps the model", async () => {
    const { karaoke, github } = setUp();
    karaoke.downloadModel();
    await until(() => true);
    github.half();
    github.rest();
    await until(() => karaoke.setup().model.state === "ready");
    await karaoke.save(SONG, body(OGG));
    karaoke.clearSongs();
    expect(karaoke.setup()).toEqual({ model: { state: "ready" }, songs: 0, bytes: 0 });
  });
});

describe("karaoke list", () => {
  const MOCK: Track = {
    id: SONG,
    title: "Mock Song",
    artists: [{ id: "artist_1", name: "Mock Artist" }],
    durationMs: 200_000,
    artworkUrl: "",
    kind: "official-audio",
  };

  test("lists each song with the song it was made from, the newest first", async () => {
    const { karaoke } = setUp();
    await karaoke.save(SONG, body(OGG), MOCK);
    await Bun.sleep(5);
    await karaoke.save("local:0123456789abcdef" as LocalId, body(OGG));
    const made = karaoke.made();
    expect(made.map((m) => m.id)).toEqual(["local:0123456789abcdef" as LocalId, SONG]);
    expect(made[1]).toMatchObject({ track: MOCK, bytes: OGG.length });
    expect(made[0]?.track).toBeNull();
    // The notes beside the songs aren't songs.
    expect(karaoke.setup()).toMatchObject({ songs: 2, bytes: 2 * OGG.length });
  });

  test("a song made before names were kept is listed by its file name", async () => {
    const { karaoke, dir } = setUp();
    await karaoke.save("local:0123456789abcdef" as LocalId, body(OGG));
    rmSync(join(dir, "songs", "local-0123456789abcdef.json"));
    expect(karaoke.made()).toMatchObject([{ id: "local:0123456789abcdef", track: null }]);
  });

  test("clearing some songs leaves the others", async () => {
    const { karaoke } = setUp();
    await karaoke.save(SONG, body(OGG), MOCK);
    await karaoke.save(OTHER, body(OGG));
    karaoke.clearSongs([SONG]);
    expect(karaoke.made().map((m) => m.id)).toEqual([OTHER]);
    expect(karaoke.setup().songs).toBe(1);
  });

  test("the routes take the song's name, list, and clear one song", async () => {
    const { karaoke } = setUp();
    const app = karaokeRoutes(karaoke);
    await app.request(
      new Request(`http://looptone.test/api/karaoke/songs/${SONG}`, {
        method: "PUT",
        headers: {
          "content-type": "audio/ogg",
          "x-looptone-track": encodeURIComponent(JSON.stringify(MOCK)),
        },
        body: OGG,
      }),
    );
    expect(await (await app.request("/api/karaoke/made")).json()).toMatchObject([
      { id: SONG, track: MOCK },
    ]);
    const cleared = await app.request(`/api/karaoke/songs/${SONG}`, { method: "DELETE" });
    expect(await cleared.json()).toMatchObject({ songs: 0 });
  });
});

describe("karaoke routes", () => {
  const put = (id: string, type: string, bytes: Uint8Array) =>
    new Request(`http://looptone.test/api/karaoke/songs/${id}`, {
      method: "PUT",
      headers: { "content-type": type },
      body: bytes,
    });

  test("an instrumental is sent as Ogg, then streams", async () => {
    const { karaoke } = setUp();
    const app = karaokeRoutes(karaoke);
    expect((await app.request(put(SONG, "text/plain", OGG))).status).toBe(415);
    expect((await app.request(put("not an id", "audio/ogg", OGG))).status).toBe(400);
    const saved = await app.request(put(SONG, "audio/ogg", OGG));
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ songs: 1 });

    const asked = await app.request(`/api/karaoke/songs?ids=${SONG},${OTHER},bad`);
    expect(await asked.json()).toEqual({ [SONG]: { state: "ready" } });
    const stream = await app.request(`/stream/${SONG}/karaoke`);
    expect(stream.headers.get("content-type")).toBe("audio/ogg");
    expect((await app.request(`/stream/${OTHER}/karaoke`)).status).toBe(404);
  });

  test("the model downloads only on a JSON request, and is served once here", async () => {
    const { karaoke, github } = setUp();
    const app = karaokeRoutes(karaoke);
    expect((await app.request("/api/karaoke/model")).status).toBe(404);
    expect((await app.request("/api/karaoke/model", { method: "POST" })).status).toBe(415);
    const started = await app.request("/api/karaoke/model", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(started.status).toBe(202);
    await until(() => true);
    github.half();
    github.rest();
    await until(() => karaoke.setup().model.state === "ready");
    const served = await app.request("/api/karaoke/model");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(MODEL);
  });
});
