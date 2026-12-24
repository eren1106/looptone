import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { LocalLibrary, Playlist, SavedTrack, Track } from "@looptone/core";
import * as fc from "fast-check";
import { createApp } from "./app";
import type { Catalog } from "./catalog";
import { localId } from "./local";
import { createStreams } from "./streams";
import { memoryLibrary, removeTemps, tempDir } from "./testing";

afterEach(removeTemps);

// Tiny silent audio files, made here: no recorded audio is involved.

const ascii = (text: string) => new TextEncoder().encode(text);
const u32le = (n: number) => new Uint8Array(new Uint32Array([n]).buffer);
const u16le = (n: number) => new Uint8Array(new Uint16Array([n]).buffer);
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const chunk = (id: string, data: Uint8Array) =>
  concat(
    ascii(id),
    u32le(data.length),
    data,
    data.length % 2 ? new Uint8Array(1) : new Uint8Array(),
  );

/** A silent 8 kHz mono WAV of `seconds`, with RIFF INFO tags: INAM title, IART artist, IPRD album. */
function wav(seconds: number, info: Record<string, string> = {}): Uint8Array {
  const rate = 8000;
  const format = concat(u16le(1), u16le(1), u32le(rate), u32le(rate * 2), u16le(2), u16le(16));
  const tags = Object.entries(info).map(([id, text]) =>
    chunk(id, concat(ascii(text), new Uint8Array(1))),
  );
  const list = tags.length ? chunk("LIST", concat(ascii("INFO"), ...tags)) : new Uint8Array();
  const body = concat(
    ascii("WAVE"),
    chunk("fmt ", format),
    chunk("data", new Uint8Array(Math.round(rate * seconds) * 2)),
    list,
  );
  return concat(ascii("RIFF"), u32le(body.length), body);
}

/** A 1×1 PNG, for an embedded cover. */
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

/** Silent MPEG-1 Layer III frames (128 kbps, 44.1 kHz) after an ID3v2.3 tag. */
function mp3(tags: { title?: string; artist?: string; album?: string; cover?: Uint8Array }) {
  const frame = (id: string, data: Uint8Array) => {
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, data.length);
    return concat(ascii(id), size, new Uint8Array(2), data);
  };
  const text = (id: string, value?: string) =>
    value ? frame(id, concat(new Uint8Array(1), ascii(value))) : new Uint8Array();
  const picture = tags.cover
    ? frame(
        "APIC",
        concat(new Uint8Array(1), ascii("image/png\0"), Uint8Array.of(3, 0), tags.cover),
      )
    : new Uint8Array();
  const frames = concat(
    text("TIT2", tags.title),
    text("TPE1", tags.artist),
    text("TALB", tags.album),
    picture,
  );
  const n = frames.length;
  const syncsafe = Uint8Array.of((n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127);
  const header = concat(ascii("ID3"), Uint8Array.of(3, 0, 0), syncsafe);
  const audio = new Uint8Array(417 * 20);
  for (let i = 0; i < 20; i++) audio.set([0xff, 0xfb, 0x90, 0x64], i * 417);
  return concat(header, frames, audio);
}

function put(path: string, bytes: Uint8Array | string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

/** A music folder with a tagged MP3 and WAV, an untagged WAV, a broken file and some non-audio. */
function musicFolder() {
  const root = tempDir();
  put(
    join(root, "Mock Album", "one.mp3"),
    mp3({ title: "Quiet One", artist: "Mock Artist", album: "Mock Album", cover: PNG }),
  );
  put(join(root, "Mock Album", "two.wav"), wav(0.5, { INAM: "Quiet Two", IART: "Mock Artist" }));
  put(join(root, "loose", "untagged.wav"), wav(0.25));
  put(join(root, "loose", "broken.flac"), "not audio at all");
  put(join(root, "notes.txt"), "a text file");
  put(join(root, "Mock Album", "cover.png"), PNG);
  return root;
}

const byTitle = (state: LocalLibrary, title: string) =>
  state.tracks.find((t) => t.track.title === title)?.track;
const titles = (state: LocalLibrary) => state.tracks.map((t) => t.track.title).sort();

describe("scanning music folders", () => {
  test("a scan reads the tags, falls back to the file name, and leaves out what is not audio", async () => {
    const { local } = memoryLibrary();
    const root = musicFolder();
    await local.setFolders([root]);
    const state = local.state();
    expect(titles(state)).toEqual(["Quiet One", "Quiet Two", "broken", "untagged"]);
    expect(state.lastScan).toMatchObject({ songs: 4, added: 4, removed: 0, unreadable: [] });
    expect(state.scanning).toBeNull();

    const path = join(root, "Mock Album", "one.mp3");
    const one = byTitle(state, "Quiet One") as Track;
    expect(one.id).toBe(localId(path));
    expect(one.id).toMatch(/^local:[0-9a-f]{16}$/);
    expect(one.kind).toBe("local-file");
    expect(one.artists).toEqual([{ id: "", name: "Mock Artist" }]);
    expect(one.album?.name).toBe("Mock Album");
    expect(one.artworkUrl).toStartWith(`/api/local/${one.id}/cover?v=`);
    expect(one.durationMs).toBeGreaterThan(0);

    expect(byTitle(state, "Quiet Two")).toMatchObject({ durationMs: 500, artworkUrl: "" });
    expect(byTitle(state, "untagged")).toMatchObject({ artists: [], durationMs: 250 });
    expect(byTitle(state, "broken")).toMatchObject({ artists: [], durationMs: 0 });
  });

  test("a rescan drops files that are gone, adds new ones, and reads changed ones again", async () => {
    const { local } = memoryLibrary();
    const root = musicFolder();
    await local.setFolders([root]);
    const before = byTitle(local.state(), "Quiet One");
    const foundAt = local.state().tracks.find((t) => t.track.title === "Quiet One")?.addedAt;

    rmSync(join(root, "Mock Album", "two.wav"));
    put(join(root, "new", "three.wav"), wav(0.5, { INAM: "Quiet Three" }));
    put(join(root, "loose", "untagged.wav"), wav(0.3, { INAM: "Now Tagged" }));
    await local.scan();

    const after = local.state();
    expect(titles(after)).toEqual(["Now Tagged", "Quiet One", "Quiet Three", "broken"]);
    expect(after.lastScan).toMatchObject({ songs: 4, added: 1, removed: 1 });
    expect(byTitle(after, "Quiet One")).toEqual(before as Track);
    expect(after.tracks.find((t) => t.track.title === "Quiet One")?.addedAt).toBe(
      foundAt as number,
    );
  });

  test("a file renamed only in letter case stays in the library", async () => {
    const { local } = memoryLibrary();
    const root = tempDir();
    put(join(root, "mock song.wav"), wav(0.1));
    await local.setFolders([root]);
    const before = local.state().tracks[0];
    renameSync(join(root, "mock song.wav"), join(root, "Mock Song.wav"));
    await local.scan();
    expect(titles(local.state())).toEqual(["Mock Song"]);
    // Windows ignores letter case, so there it is still the same song: likes and dates stay.
    if (process.platform !== "win32") return;
    expect(local.state().tracks[0]?.track.id).toBe(before?.track.id as Track["id"]);
    expect(local.state().tracks[0]?.addedAt).toBe(before?.addedAt as number);
    expect(local.state().lastScan).toMatchObject({ songs: 1, added: 0, removed: 0 });
  });

  test("after any changes on disk, a scan leaves exactly the songs that are there", async () => {
    const names = ["a.wav", "A.wav", "b.wav", "sub/c.wav", "sub/C.WAV", "notes.txt"];
    const change = fc.record({
      name: fc.constantFrom(...names),
      to: fc.constantFrom("write", "remove", "flip case"),
      folders: fc.constantFrom(["."], [".", "sub"], ["sub", "."], ["sub"]),
    });
    const run = async (changes: { name: string; to: string; folders: readonly string[] }[]) => {
      const { local, db } = memoryLibrary();
      const root = tempDir();
      mkdirSync(join(root, "sub"));
      for (const { name, to, folders } of changes) {
        const path = join(root, name);
        const there = readdirSync(dirname(path)).find((f) => f === basename(path));
        if (to === "write") put(path, wav(0.01));
        else if (to === "remove") rmSync(path, { force: true });
        else if (there) {
          const flip = there === there.toLowerCase() ? there.toUpperCase() : there.toLowerCase();
          renameSync(path, join(dirname(path), flip));
        }
        await local.setFolders(folders.map((f) => join(root, f)));
        const onDisk = new Set(
          folders.flatMap((f) =>
            (readdirSync(join(root, f), { recursive: true }) as string[])
              .filter((file) => /\.wav$/i.test(file))
              .map((file) => join(root, f, file)),
          ),
        );
        const found = local.state().tracks.map((t) => local.file(t.track.id));
        expect(new Set(found)).toEqual(onDisk);
        expect(local.state().lastScan?.songs).toBe(onDisk.size);
      }
      db.close();
    };
    await fc.assert(fc.asyncProperty(fc.array(change, { maxLength: 6 }), run), { numRuns: 40 });
  });

  test("songs stay in the order the user gave them, and new files go on top", async () => {
    const { library, local } = memoryLibrary();
    const root = tempDir();
    const file = (n: number) => join(root, `Mock Song ${n}.wav`);
    const id = (n: number) => localId(file(n));
    const order = () => local.state().tracks.map((t) => Number(t.track.title.at(-1)));
    for (const n of [1, 2, 3]) put(file(n), wav(0.1));
    await local.setFolders([root]);
    library.order.move("local", id(1), null);
    library.order.move("local", id(3), id(2));
    expect(order()).toEqual([3, 2, 1]);

    put(file(4), wav(0.1));
    // A changed file is the same song.
    put(file(2), wav(0.2));
    await local.scan();
    expect(order()).toEqual([4, 3, 2, 1]);

    // A file that goes away and comes back is a new one.
    rmSync(file(2));
    await local.scan();
    expect(order()).toEqual([4, 3, 1]);
    library.order.move("local", id(4), null);
    put(file(2), wav(0.1));
    await local.scan();
    expect(order()).toEqual([2, 3, 1, 4]);
  });

  test("a folder that cannot be read keeps its songs; a folder taken out of the list loses them", async () => {
    const { local } = memoryLibrary();
    const first = tempDir();
    const second = tempDir();
    put(join(first, "a.wav"), wav(0.1, { INAM: "From First" }));
    put(join(second, "b.wav"), wav(0.1, { INAM: "From Second" }));
    await local.setFolders([first, second]);

    renameSync(first, `${first}-unplugged`);
    await local.scan();
    expect(titles(local.state())).toEqual(["From First", "From Second"]);
    expect(local.state().lastScan?.unreadable).toEqual([first]);
    renameSync(`${first}-unplugged`, first);

    await local.setFolders([second]);
    expect(titles(local.state())).toEqual(["From Second"]);
    expect(local.state().lastScan).toMatchObject({ removed: 1, unreadable: [] });
  });
});

describe("local songs in the app", () => {
  function setup() {
    const seen: string[] = [];
    const deps = memoryLibrary();
    const app = createApp({
      ...deps,
      catalog: {} as Catalog,
      streams: createStreams([]),
      fetch: (async (input: string | URL | Request): Promise<Response> => {
        seen.push(String(input));
        throw new Error("no network in this test");
      }) as typeof fetch,
    });
    const call = (
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ) =>
      app.request(path, {
        method,
        headers: {
          ...headers,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    return { ...deps, call, seen };
  }

  test("the folder setting refuses a relative or missing folder, and saving it starts a scan", async () => {
    const { call } = setup();
    const relative = await call("PUT", "/api/local/folders", { folders: ["songs/mine"] });
    expect(relative.status).toBe(400);
    expect(((await relative.json()) as { error: string }).error).toContain("full path");
    const missing = join(tempDir(), "nothing here");
    expect((await call("PUT", "/api/local/folders", { folders: [missing] })).status).toBe(400);
    expect((await call("PUT", "/api/local/folders", { folders: "x" })).status).toBe(400);

    const root = musicFolder();
    const saved = await call("PUT", "/api/local/folders", { folders: [root, root] });
    expect(saved.status).toBe(202);
    expect(((await saved.json()) as LocalLibrary).folders).toEqual([root]);
    const get = async () => (await (await call("GET", "/api/local")).json()) as LocalLibrary;
    let state = await get();
    for (let i = 0; state.scanning && i < 400; i++) {
      await Bun.sleep(5);
      state = await get();
    }
    expect(state.tracks.length).toBe(4);
    expect((await call("POST", "/api/local/scan")).status).toBe(202);
  });

  test("a local song plays from its file with Range, joins likes and playlists, and shows its cover", async () => {
    const { call, local, seen } = setup();
    const root = musicFolder();
    await local.setFolders([root]);
    const one = byTitle(local.state(), "Quiet One") as Track;
    const two = byTitle(local.state(), "Quiet Two") as Track;

    const part = await call("GET", `/stream/${one.id}`, undefined, { range: "bytes=0-2" });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("ID3");
    expect(part.headers.get("content-type")).toBe("audio/mpeg");
    const wave = await call("GET", `/stream/${two.id}`, undefined, { range: "bytes=8-11" });
    expect(await wave.text()).toBe("WAVE");
    expect(wave.headers.get("content-type")).toBe("audio/wav");

    expect((await call("PUT", `/api/likes/${one.id}`, { track: one })).status).toBe(200);
    const likes = (await (await call("GET", "/api/likes")).json()) as SavedTrack[];
    expect(likes.map((l) => l.track)).toEqual([one]);
    const made = await call("POST", "/api/playlists", { name: "Mine", tracks: [one, two] });
    expect(((await made.json()) as Playlist).trackIds).toEqual([one.id, two.id]);

    const cover = await call("GET", one.artworkUrl);
    expect(cover.status).toBe(200);
    expect(cover.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await cover.arrayBuffer())).toEqual(PNG);
    expect((await call("GET", `/api/local/${two.id}/cover`)).status).toBe(404);
    expect(seen).toEqual([]);
  });

  test("a liked local song whose file goes away comes back with it after a rescan", async () => {
    const { call, local, library } = setup();
    const root = musicFolder();
    await local.setFolders([root]);
    const one = byTitle(local.state(), "Quiet One") as Track;
    library.like(one);
    const path = join(root, "Mock Album", "one.mp3");

    renameSync(path, `${path}.away`);
    await local.scan();
    expect(byTitle(local.state(), "Quiet One")).toBeUndefined();
    expect(library.likes().map((l) => l.track.id)).toEqual([one.id]);
    expect((await call("GET", `/stream/${one.id}`)).status).toBe(404);

    renameSync(`${path}.away`, path);
    await local.scan();
    expect(byTitle(local.state(), "Quiet One")?.id).toBe(one.id);
    expect((await call("GET", `/stream/${one.id}`)).status).toBe(200);
  });
});
