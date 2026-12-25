import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { LocalId, Track, VideoId } from "@looptone/core";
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
  const source = (name: string) => ({
    url: `https://example.test/${name}.onnx`,
    sha256: sha256(model),
  });
  const karaoke = createKaraoke({
    dir,
    fetch: github.fetchFn,
    models: { all: source("model"), lead: source("lead") },
  });
  return { dir, github, karaoke, all: karaoke.of("all"), lead: karaoke.of("lead") };
}

const body = (bytes: Uint8Array) => new Response(bytes).body as ReadableStream<Uint8Array>;

describe("karaoke setup", () => {
  test("nothing is downloaded until asked", () => {
    const { all } = setUp();
    expect(all.setup()).toEqual({ model: { state: "missing" }, songs: 0, bytes: 0 });
    expect(all.modelFile()).toBeNull();
  });

  test("the model downloads with its progress, then is ready", async () => {
    const { github, all } = setUp();
    all.downloadModel();
    expect(all.setup().model).toEqual({ state: "downloading", percent: 0 });
    await until(() => true);
    github.half();
    await until(() => {
      const model = all.setup().model;
      return model.state === "downloading" && model.percent === 50;
    });
    github.rest();
    await until(() => all.setup().model.state === "ready");
    expect(await Bun.file(all.modelFile() ?? "").text()).toBe("mock model bytes");
  });

  test("a file that isn't the expected one is thrown away", async () => {
    const { github, dir, all } = setUp(new TextEncoder().encode("another file"));
    all.downloadModel();
    await until(() => true);
    github.rest();
    await until(() => all.setup().model.state === "failed");
    expect(all.setup().model).toEqual({
      state: "failed",
      reason: "The downloaded model isn't the expected file, so it was thrown away.",
    });
    expect(existsSync(join(dir, "models", "model.onnx"))).toBe(false);
    expect(readdirSync(join(dir, ".work"))).toEqual([]);
  });

  test("a refused download says so, and can be tried again", async () => {
    const { github, all } = setUp();
    github.answer(404);
    all.downloadModel();
    await until(() => all.setup().model.state === "failed");
    expect(all.setup().model).toEqual({
      state: "failed",
      reason: "The download failed: the server answered 404.",
    });
    github.answer(200);
    all.downloadModel();
    expect(all.setup().model.state).toBe("downloading");
  });

  test("removing stops a download and deletes the model and every song", async () => {
    const { github, all } = setUp();
    all.downloadModel();
    await until(() => true);
    github.half();
    all.removeAll();
    expect(all.setup().model).toEqual({ state: "missing" });

    all.downloadModel();
    await until(() => true);
    github.half();
    github.rest();
    await until(() => all.setup().model.state === "ready");
    await all.save(SONG, body(OGG));
    all.removeAll();
    expect(all.setup()).toEqual({ model: { state: "missing" }, songs: 0, bytes: 0 });
  });
});

describe("karaoke songs", () => {
  test("a saved instrumental is ready and counted", async () => {
    const { karaoke, all } = setUp();
    expect(karaoke.songs([SONG, OTHER])).toEqual({});
    expect(await all.save(SONG, body(OGG))).toBeNull();
    expect(karaoke.songs([SONG, OTHER])).toEqual({ [SONG]: ["all"] });
    expect(await Bun.file(all.file(SONG) ?? "").text()).toBe("OggS mock instrumental");
    expect(all.setup()).toMatchObject({ songs: 1, bytes: OGG.length });
  });

  test("a local song's id makes a file name Windows allows", async () => {
    const { all } = setUp();
    await all.save("local:0123456789abcdef" as LocalId, body(OGG));
    expect(all.file("local:0123456789abcdef" as LocalId)).toEndWith("local-0123456789abcdef.ogg");
  });

  test("what isn't an Ogg file is refused and leaves nothing", async () => {
    const { dir, all } = setUp();
    expect(await all.save(SONG, body(new TextEncoder().encode("<html>")))).toBe(
      "This isn't an Ogg file.",
    );
    expect(all.file(SONG)).toBeNull();
    expect(readdirSync(join(dir, ".work"))).toEqual([]);
  });

  test("clearing deletes the songs and keeps the model", async () => {
    const { github, all } = setUp();
    all.downloadModel();
    await until(() => true);
    github.half();
    github.rest();
    await until(() => all.setup().model.state === "ready");
    await all.save(SONG, body(OGG));
    all.clearSongs();
    expect(all.setup()).toEqual({ model: { state: "ready" }, songs: 0, bytes: 0 });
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
    const { all } = setUp();
    await all.save(SONG, body(OGG), MOCK);
    await Bun.sleep(5);
    await all.save("local:0123456789abcdef" as LocalId, body(OGG));
    const made = all.made();
    expect(made.map((m) => m.id)).toEqual(["local:0123456789abcdef" as LocalId, SONG]);
    expect(made[1]).toMatchObject({ track: MOCK, bytes: OGG.length });
    expect(made[0]?.track).toBeNull();
    // The notes beside the songs aren't songs.
    expect(all.setup()).toMatchObject({ songs: 2, bytes: 2 * OGG.length });
  });

  test("a song made before names were kept is listed by its file name", async () => {
    const { dir, all } = setUp();
    await all.save("local:0123456789abcdef" as LocalId, body(OGG));
    rmSync(join(dir, "songs", "local-0123456789abcdef.json"));
    expect(all.made()).toMatchObject([{ id: "local:0123456789abcdef", track: null }]);
  });

  test("clearing some songs leaves the others", async () => {
    const { all } = setUp();
    await all.save(SONG, body(OGG), MOCK);
    await all.save(OTHER, body(OGG));
    all.clearSongs([SONG]);
    expect(all.made().map((m) => m.id)).toEqual([OTHER]);
    expect(all.setup().songs).toBe(1);
  });

  test("the routes take the song's name, list, and clear one song", async () => {
    const { karaoke } = setUp();
    const app = karaokeRoutes(karaoke);
    await app.request(
      new Request(`http://looptone.test/api/karaoke/all/songs/${SONG}`, {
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
    const cleared = await app.request(`/api/karaoke/all/songs/${SONG}`, { method: "DELETE" });
    expect(await cleared.json()).toMatchObject({ all: { songs: 0 } });
  });
});

describe("the lead singer only", () => {
  test("has a model and songs of its own, beside the other's", async () => {
    const { karaoke, github, all, lead, dir } = setUp();
    await all.save(SONG, body(OGG));
    await Bun.sleep(5);
    await lead.save(SONG, body(OGG));
    await lead.save(OTHER, body(OGG));
    expect(karaoke.songs([SONG, OTHER])).toEqual({ [SONG]: ["all", "lead"], [OTHER]: ["lead"] });
    expect(karaoke.made().at(-1)).toMatchObject({ id: SONG, voices: "all" });
    lead.downloadModel();
    await until(() => true);
    github.half();
    github.rest();
    await until(() => karaoke.setup().lead.model.state === "ready");
    expect(existsSync(join(dir, "lead", "models", "lead.onnx"))).toBe(true);
    expect(karaoke.setup().all).toMatchObject({ model: { state: "missing" }, songs: 1 });
    // Taking one away leaves the other.
    lead.removeAll();
    expect(karaoke.setup().lead).toEqual({ model: { state: "missing" }, songs: 0, bytes: 0 });
    expect(karaoke.songs([SONG, OTHER])).toEqual({ [SONG]: ["all"] });
    await lead.save(OTHER, body(OGG));
    karaoke.clearSongs();
    expect(karaoke.made()).toEqual([]);
  });

  test("has routes of its own", async () => {
    const { karaoke, lead } = setUp();
    const app = karaokeRoutes(karaoke);
    await lead.save(SONG, body(OGG));
    expect((await app.request(`/stream/${SONG}/karaoke/lead`)).status).toBe(200);
    expect((await app.request(`/stream/${SONG}/karaoke/all`)).status).toBe(404);
    expect((await app.request("/api/karaoke/nobody/model")).status).toBe(404);
  });
});

describe("karaoke routes", () => {
  const put = (id: string, type: string, bytes: Uint8Array) =>
    new Request(`http://looptone.test/api/karaoke/all/songs/${id}`, {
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
    expect(await saved.json()).toMatchObject({ all: { songs: 1 } });

    const asked = await app.request(`/api/karaoke/songs?ids=${SONG},${OTHER},bad`);
    expect(await asked.json()).toEqual({ [SONG]: ["all"] });
    const stream = await app.request(`/stream/${SONG}/karaoke/all`);
    expect(stream.headers.get("content-type")).toBe("audio/ogg");
    expect((await app.request(`/stream/${OTHER}/karaoke/all`)).status).toBe(404);
  });

  test("the model downloads only on a JSON request, and is served once here", async () => {
    const { karaoke, github, all } = setUp();
    const app = karaokeRoutes(karaoke);
    expect((await app.request("/api/karaoke/all/model")).status).toBe(404);
    expect((await app.request("/api/karaoke/all/model", { method: "POST" })).status).toBe(415);
    const started = await app.request("/api/karaoke/all/model", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(started.status).toBe(202);
    await until(() => true);
    github.half();
    github.rest();
    await until(() => all.setup().model.state === "ready");
    const served = await app.request("/api/karaoke/all/model");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(MODEL);
  });
});
