// Karaoke: songs played without the singer. The page removes the vocals itself, on the computer's
// graphics card; the server keeps what that needs: the models, downloaded only when the owner asks,
// and the instrumentals the page sends back once made.
//
// The folder: `models` holds the model that takes all vocals out, `songs` the instrumentals made
// with it, and `.work` whatever is still arriving, so that a half file is never served or mistaken
// for a whole one. `lead` holds the same three for the model that takes only the lead singer out.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  KARAOKE_MODELS,
  KARAOKE_VOICES,
  type KaraokeMade,
  type KaraokeModel,
  type KaraokeSetup,
  type KaraokeSongs,
  type KaraokeVoices,
  parseTrack,
  parseTrackId,
  type Track,
  type TrackId,
} from "@looptone/core";
import { type Context, Hono } from "hono";
import { fileWriter, serveFile } from "./files";

const WORK = ".work";
/** The page saves instrumentals as Ogg Opus. */
const FORMAT = "ogg";
/** Most songs at once a client may ask about: the one playing and the next few. */
const MAX_ASKED = 5;
/** An instrumental bigger than this is no song: an hour of Opus at 160 kbps is about 72 MB. */
const MAX_SONG_BYTES = 100 * 1024 * 1024;

const removeQuietly = (path: string) => {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Still open (a song playing on Windows): it goes with the next clear or startup.
  }
};

/** A song's file name: a local id's ":" is not allowed in Windows file names. */
const nameOf = (id: TrackId) => id.replace(":", "-");
/** The id back from a file name, for a song made before its id was kept beside it. */
const idOf = (name: string): TrackId | null =>
  parseTrackId(name.startsWith("local-") ? `local:${name.slice(6)}` : name);

type Options = {
  /** The karaoke folder. Looptone owns it. */
  dir: string;
  fetch?: typeof fetch;
  /** Each model's address and fingerprint, replaced in tests. */
  models?: Record<KaraokeVoices, { url: string; sha256: string }>;
};

/** One model, and the instrumentals made with it. */
function createRemover(
  voices: KaraokeVoices,
  dir: string,
  source: { url: string; sha256: string },
  fetchFn: typeof fetch,
) {
  const models = join(dir, "models");
  const songs = join(dir, "songs");
  const work = join(dir, WORK);
  let download: { percent: number; stop: AbortController } | null = null;
  let downloadFailure: string | null = null;

  removeQuietly(work);
  mkdirSync(songs, { recursive: true });
  mkdirSync(work, { recursive: true });

  const songFile = (id: TrackId) => join(songs, `${nameOf(id)}.${FORMAT}`);
  /** Beside each song: its id and the song it was made from, for the list in Settings. */
  const aboutFile = (id: TrackId) => join(songs, `${nameOf(id)}.json`);
  const songNames = () => readdirSync(songs).filter((f) => f.endsWith(`.${FORMAT}`));
  const modelFile = join(models, basename(source.url));
  const workFile = (name: string) => join(work, `${name}-${crypto.randomUUID().slice(0, 8)}`);

  function model(): KaraokeModel {
    if (download) return { state: "downloading", percent: download.percent };
    if (existsSync(modelFile)) return { state: "ready" };
    if (downloadFailure) return { state: "failed", reason: downloadFailure };
    return { state: "missing" };
  }

  function setup(): KaraokeSetup[KaraokeVoices] {
    const names = songNames();
    const bytes = names.reduce((n, name) => n + statSync(join(songs, name)).size, 0);
    return { model: model(), songs: names.length, bytes };
  }

  /** Download into `.work`, check the fingerprint, and only then move it into `models`. */
  async function fetchModel(current: { percent: number; stop: AbortController }): Promise<void> {
    const into = workFile("model");
    try {
      const response = await fetchFn(source.url, { signal: current.stop.signal });
      if (!response.ok || !response.body)
        throw new Error(`The download failed: the server answered ${response.status}.`);
      const total = Number(response.headers.get("content-length")) || 0;
      const hash = createHash("sha256");
      const writer = fileWriter(into);
      let got = 0;
      try {
        for await (const chunk of response.body) {
          hash.update(chunk);
          await writer.write(chunk);
          got += chunk.byteLength;
          if (total) current.percent = Math.min(99, Math.floor((got / total) * 100));
        }
      } finally {
        await writer.end();
      }
      if (hash.digest("hex") !== source.sha256)
        throw new Error("The downloaded model isn't the expected file, so it was thrown away.");
      mkdirSync(models, { recursive: true });
      renameSync(into, modelFile);
    } finally {
      removeQuietly(into);
    }
  }

  return {
    setup,

    /** Start downloading the model. Asking while it downloads, or once it is here, does nothing. */
    downloadModel(): void {
      if (download || existsSync(modelFile)) return;
      downloadFailure = null;
      const current = { percent: 0, stop: new AbortController() };
      download = current;
      fetchModel(current)
        .catch((e: unknown) => {
          if (current.stop.signal.aborted) return;
          downloadFailure =
            (e as Error).name === "TypeError"
              ? "Couldn't reach GitHub to download the model."
              : (e as Error).message;
        })
        .finally(() => {
          if (download === current) download = null;
        });
    },

    /** The model, for the page to run, or null until it is downloaded. */
    modelFile(): string | null {
      return existsSync(modelFile) ? modelFile : null;
    },

    /** Stop the download and delete the model and every instrumental. */
    removeAll(): void {
      download?.stop.abort();
      download = null;
      downloadFailure = null;
      removeQuietly(models);
      removeQuietly(songs);
      mkdirSync(songs, { recursive: true });
    },

    /** Delete the instrumentals made so far, or only those of `ids`. The model stays. */
    clearSongs(ids?: readonly TrackId[]): void {
      if (!ids) {
        for (const name of readdirSync(songs)) removeQuietly(join(songs, name));
        return;
      }
      for (const id of ids) {
        removeQuietly(songFile(id));
        removeQuietly(aboutFile(id));
      }
    },

    /** Every instrumental made. */
    made(): KaraokeMade[] {
      const list: KaraokeMade[] = [];
      for (const name of songNames()) {
        const base = name.slice(0, -FORMAT.length - 1);
        let about: { id?: unknown; track?: unknown } = {};
        try {
          about = JSON.parse(readFileSync(join(songs, `${base}.json`), "utf8"));
        } catch {
          // Made before names were kept, or the note is damaged: the song is still listed.
        }
        const id = (typeof about.id === "string" ? parseTrackId(about.id) : null) ?? idOf(base);
        if (!id) continue;
        const stat = statSync(join(songs, name));
        const track = parseTrack(about.track);
        list.push({ id, voices, track, bytes: stat.size, madeAt: stat.mtimeMs });
      }
      return list;
    },

    /** Keep an instrumental the page made, of `track`. Null when it is saved, else why not. */
    async save(
      id: TrackId,
      body: ReadableStream<Uint8Array>,
      track: Track | null = null,
    ): Promise<string | null> {
      const into = workFile(nameOf(id));
      const writer = fileWriter(into);
      let size = 0;
      let start = new Uint8Array(0);
      let failure: string | null = null;
      try {
        try {
          for await (const chunk of body) {
            size += chunk.byteLength;
            if (size > MAX_SONG_BYTES) {
              failure = "This file is too big for a song.";
              break;
            }
            if (start.length < 4) start = Uint8Array.from([...start, ...chunk.subarray(0, 4)]);
            await writer.write(chunk);
          }
        } finally {
          await writer.end();
        }
        if (!failure && new TextDecoder().decode(start.subarray(0, 4)) !== "OggS")
          failure = "This isn't an Ogg file.";
        if (!failure) {
          renameSync(into, songFile(id));
          writeFileSync(aboutFile(id), JSON.stringify({ id, track }));
        }
        return failure;
      } finally {
        removeQuietly(into);
      }
    },

    /** A song's instrumental, or null until it is made. */
    file(id: TrackId): string | null {
      const path = songFile(id);
      return existsSync(path) ? path : null;
    },

    close(): void {
      download?.stop.abort();
    },
  };
}

export function createKaraoke({ dir, fetch: fetchFn = fetch, models = KARAOKE_MODELS }: Options) {
  const removers = {
    all: createRemover("all", dir, models.all, fetchFn),
    lead: createRemover("lead", join(dir, "lead"), models.lead, fetchFn),
  };
  const every = Object.values(removers);
  return {
    /** What takes these voices out. */
    of: (voices: KaraokeVoices) => removers[voices],

    setup: (): KaraokeSetup => ({ all: removers.all.setup(), lead: removers.lead.setup() }),

    /** Every instrumental made, the newest first. */
    made: (): KaraokeMade[] =>
      every.flatMap((remover) => remover.made()).sort((a, b) => b.madeAt - a.madeAt),

    /** The voices each of these songs was already made without. The others are left out. */
    songs(ids: readonly TrackId[]): KaraokeSongs {
      const made = ids.map(
        (id) => [id, KARAOKE_VOICES.filter((voices) => removers[voices].file(id))] as const,
      );
      return Object.fromEntries(made.filter(([, voices]) => voices.length > 0));
    },

    /** Delete every instrumental. The models stay. */
    clearSongs(): void {
      for (const remover of every) remover.clearSongs();
    },

    close(): void {
      for (const remover of every) remover.close();
    },
  };
}

export type Karaoke = ReturnType<typeof createKaraoke>;

/** Track ids from a comma list, the bad ones left out. */
function idsOf(values: string[]): TrackId[] {
  const ids = values.flatMap((v) => parseTrackId(v) ?? []);
  return [...new Set(ids)].slice(0, MAX_ASKED);
}

/**
 * A body of this type makes a page from another site ask the server first, which it never allows.
 * PUT always asks first anyway; the check also keeps out what isn't the expected file.
 */
const typeOnly = (c: Context, type: string) =>
  (c.req.header("content-type") ?? "").startsWith(type)
    ? null
    : c.json({ error: `Send ${type}` }, 415);

export function karaokeRoutes(karaoke: Karaoke) {
  const app = new Hono();

  app.get("/api/karaoke", (c) => c.json(karaoke.setup()));
  app.get("/api/karaoke/made", (c) => c.json(karaoke.made()));
  app.get("/api/karaoke/songs", (c) =>
    c.json(karaoke.songs(idsOf((c.req.query("ids") ?? "").split(",")))),
  );
  app.delete("/api/karaoke/songs", (c) => {
    karaoke.clearSongs();
    return c.json(karaoke.setup());
  });

  for (const voices of KARAOKE_VOICES) {
    const remover = karaoke.of(voices);
    const base = `/api/karaoke/${voices}`;

    /** The model itself, for the page to run. */
    app.get(`${base}/model`, async (c) => {
      const file = remover.modelFile();
      const served = file && (await serveFile(file, c.req.header("range")));
      return served || c.json({ error: "The model isn't downloaded" }, 404);
    });

    app.post(`${base}/model`, (c) => {
      const refused = typeOnly(c, "application/json");
      if (refused) return refused;
      remover.downloadModel();
      return c.json(karaoke.setup(), 202);
    });

    app.delete(`${base}/model`, (c) => {
      remover.removeAll();
      return c.json(karaoke.setup());
    });

    app.delete(`${base}/songs/:id`, (c) => {
      const id = parseTrackId(c.req.param("id"));
      if (!id) return c.json({ error: "Bad track id" }, 400);
      remover.clearSongs([id]);
      return c.json(karaoke.setup());
    });

    /** An instrumental the page made. */
    app.put(`${base}/songs/:id`, async (c) => {
      const id = parseTrackId(c.req.param("id"));
      if (!id) return c.json({ error: "Bad track id" }, 400);
      const refused = typeOnly(c, "audio/ogg");
      if (refused) return refused;
      const body = c.req.raw.body;
      if (!body) return c.json({ error: "Send the file" }, 400);
      // The song it was made from rides in a header, since the body is the audio.
      let track: Track | null = null;
      try {
        track = parseTrack(JSON.parse(decodeURIComponent(c.req.header("x-looptone-track") ?? "")));
      } catch {
        // No song sent, or not one: the instrumental is kept without a name.
      }
      const failure = await remover.save(id, body, track);
      return failure ? c.json({ error: failure }, 400) : c.json(karaoke.setup());
    });

    /** A song's instrumental, with byte ranges for seeking. */
    app.get(`/stream/:id/karaoke/${voices}`, async (c) => {
      const id = parseTrackId(c.req.param("id"));
      if (!id) return c.json({ error: "Bad track id" }, 400);
      const file = remover.file(id);
      const served = file && (await serveFile(file, c.req.header("range")));
      return served || c.json({ error: "No instrumental for this song yet" }, 404);
    });
  }

  return app;
}
