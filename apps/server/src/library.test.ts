import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PlaylistId, PlayReport, Track, TrackId, VideoId } from "@looptone/core";
import * as fc from "fast-check";
import { dataDir, MIGRATIONS, openDatabase, SCHEMA_VERSION, schemaVersion } from "./db";
import { createLibrary, type Edit } from "./library";

const song = (n: number, extra: Partial<Track> = {}): Track => ({
  id: `video_${String(n).padStart(5, "0")}` as VideoId,
  title: `Mock Song ${n}`,
  artists: [{ id: `UC${n}`, name: `Mock Artist ${n}` }],
  album: { id: `MPRE${n}`, name: `Mock Album ${n}` },
  durationMs: n * 1000,
  artworkUrl: `https://example.test/${n}.jpg`,
  kind: "official-audio",
  ...extra,
});

function memory() {
  let t = 1_000;
  const clock = {
    now: () => t,
    tick: (ms = 1_000) => {
      t += ms;
    },
  };
  return { library: createLibrary(openDatabase(":memory:"), clock.now), clock };
}

const ids = (tracks: { id: TrackId }[]) => tracks.map((t) => t.id);
const playlistOf = (edit: Edit) => {
  if (!edit.ok) throw new Error(`edit failed: ${edit.error}`);
  return edit.playlist;
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "looptone-"));
  temps.push(dir);
  return join(dir, "nested", "looptone.db");
};

describe("the database", () => {
  test("the library survives closing and opening the file again", () => {
    const path = tempFile();
    const first = openDatabase(path);
    const before = createLibrary(first);
    const playlist = before.createPlaylist({ name: "Mock Mix", tracks: [song(1)] });
    before.like(song(2));
    before.close();
    first.close();

    const again = openDatabase(path);
    const library = createLibrary(again);
    expect(library.playlist(playlist.id)?.tracks.map((t) => t.track)).toEqual([song(1)]);
    expect(library.likes().map((l) => l.track)).toEqual([song(2)]);
    library.close();
    again.close();
  });

  test("opening an up-to-date database applies no migration again", () => {
    const path = tempFile();
    openDatabase(path).close();
    const db = openDatabase(path);
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    db.close();
  });

  /**
   * A library as Looptone wrote it at schema 1 or 2, row by row: songs keyed by video_id. Built
   * from the shipped migrations, which never change, so it is the file an older Looptone left.
   */
  function oldLibrary(path: string, version: 1 | 2) {
    mkdirSync(dirname(path), { recursive: true });
    const old = new Database(path, { create: true, strict: true });
    for (const migration of MIGRATIONS.slice(0, version)) old.exec(migration);
    old.exec(`PRAGMA user_version = ${version}`);
    for (const n of [1, 2, 3, 4]) {
      const t = song(n);
      old.run("INSERT INTO albums (id, name) VALUES (?, ?)", [
        t.album?.id ?? "",
        t.album?.name ?? "",
      ]);
      old.run("INSERT INTO artists (id, name) VALUES (?, ?)", [`UC${n}`, `Mock Artist ${n}`]);
      old.run(
        `INSERT INTO tracks (video_id, title, album_id, duration_ms, artwork_url, kind)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [t.id, t.title, t.album?.id ?? null, t.durationMs, t.artworkUrl, t.kind],
      );
      old.run(
        "INSERT INTO track_artists (video_id, position, artist_id, name) VALUES (?, 0, ?, ?)",
        [t.id, `UC${n}`, `Mock Artist ${n}`],
      );
    }
    old.run("INSERT INTO feedback (video_id, kind, at) VALUES (?, 'like', 7)", [song(2).id]);
    old.run(
      `INSERT INTO playlists (id, name, imported_from, imported_at, created_at, updated_at)
       VALUES ('pl-1', 'Mock Mix', ?, ?, 1, 2)`,
      version === 2 ? ["PLmock", 1] : [null, null],
    );
    for (const [position, n] of [3, 1].entries())
      old.run(
        "INSERT INTO playlist_tracks (playlist_id, position, video_id, added_at) VALUES ('pl-1', ?, ?, 1)",
        [position, song(n).id],
      );
    if (version === 2)
      old.run("INSERT INTO feedback (video_id, kind, at) VALUES (?, 'import', 1)", [song(3).id]);
    old.run(
      "INSERT INTO downloads (video_id, path, bytes, saved_at) VALUES (?, 'video_00001.webm', 10, 3)",
      [song(1).id],
    );
    old.run(
      `INSERT INTO plays (id, video_id, played_at, ms_listened, position_ms, ended)
       VALUES ('play-0001', ?, 50, 4000, 4500, 1)`,
      [song(4).id],
    );
    old.close();
  }

  for (const version of [1, 2] as const)
    test(`a schema ${version} database keeps its likes, playlists and plays through the upgrade`, () => {
      const path = tempFile();
      oldLibrary(path, version);

      const db = openDatabase(path);
      const library = createLibrary(db);
      expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
      expect(library.likes()).toEqual([{ track: song(2), addedAt: 7 }]);
      const playlist = library.playlist("pl-1" as PlaylistId);
      expect(playlist?.tracks.map((t) => t.track)).toEqual([song(3), song(1)]);
      expect(playlist?.importedFrom).toEqual(
        version === 2 ? { youtubePlaylistId: "PLmock", importedAt: 1 } : undefined,
      );
      expect(library.history(10).entries).toEqual([
        { id: "play-0001", track: song(4), playedAt: 50, msListened: 4000, ended: true },
      ]);
      expect(library.lastPlay()).toEqual({ track: song(4), playedAt: 50, positionMs: 4500 });
      const kinds = db.query("SELECT track_id, kind FROM feedback ORDER BY track_id, kind").all();
      expect(kinds).toEqual([
        { track_id: song(2).id, kind: "like" },
        ...(version === 2 ? [{ track_id: song(3).id, kind: "import" }] : []),
      ]);
      expect(db.query("SELECT * FROM downloads").all()).toEqual([
        {
          track_id: song(1).id,
          requested_at: 3,
          path: "video_00001.webm",
          bytes: 10,
          saved_at: 3,
          failure: null,
          lyrics: null,
        },
      ]);
      // The upgraded file takes new writes and keeps its foreign keys whole.
      expect(
        playlistOf(library.moveTrack("pl-1" as PlaylistId, 0, 1, song(3).id)).trackIds,
      ).toEqual(ids([song(1), song(3)]));
      library.importPlaylist({ name: "Mock Import", tracks: [song(5)], youtubePlaylistId: "PLx" });
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      library.close();
      db.close();
    });

  test("a database from a newer Looptone is refused instead of being changed", () => {
    const path = tempFile();
    const db = openDatabase(path);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    expect(() => openDatabase(path)).toThrow(/Update Looptone/);
  });

  test("the data folder follows the env override, then each platform's convention", () => {
    const home = join("home", "mock");
    expect(dataDir({ LOOPTONE_DATA_DIR: "custom" }, "win32", home)).toBe("custom");
    expect(dataDir({ APPDATA: "roaming" }, "win32", home)).toBe(join("roaming", "Looptone"));
    expect(dataDir({}, "darwin", home)).toBe(
      join(home, "Library", "Application Support", "Looptone"),
    );
    expect(dataDir({ XDG_DATA_HOME: "xdg" }, "linux", home)).toBe(join("xdg", "looptone"));
    expect(dataDir({}, "linux", home)).toBe(join(home, ".local", "share", "looptone"));
  });
});

describe("songs", () => {
  test("a later copy of a song with missing details does not erase what was known", () => {
    const { library } = memory();
    library.like(song(1));
    library.recordPlay("play-0001", {
      track: song(1, { durationMs: 0, artworkUrl: "", artists: [], title: "" }),
      playedAt: 5,
      msListened: 1,
      positionMs: 1,
      ended: false,
    });
    expect(library.likes()[0]?.track).toEqual(song(1));
  });

  test("a later copy with new details updates the song", () => {
    const { library } = memory();
    library.like(song(1));
    const renamed = song(1, {
      title: "Mock Song Remastered",
      artists: [{ id: "", name: "Guest" }],
    });
    library.like(renamed);
    expect(library.likes()[0]?.track).toEqual(renamed);
  });
});

describe("likes", () => {
  test("liked songs list newest first, and liking again keeps the first date", () => {
    const { library, clock } = memory();
    library.like(song(1));
    clock.tick();
    library.like(song(2));
    clock.tick();
    expect(library.like(song(1)).addedAt).toBe(1_000);
    expect(library.likes().map((l) => [l.track.id, l.addedAt])).toEqual([
      [song(2).id, 2_000],
      [song(1).id, 1_000],
    ]);
  });

  test("unliking removes the song, and an undo can restore its date", () => {
    const { library } = memory();
    library.like(song(1), 500);
    library.unlike(song(1).id);
    expect(library.likes()).toEqual([]);
    library.unlike(song(1).id);
    expect(library.like(song(1), 500).addedAt).toBe(500);
  });
});

describe("playlists", () => {
  test("a playlist with no name gets the next free default name", () => {
    const { library } = memory();
    expect(library.createPlaylist({}).name).toBe("My playlist #1");
    library.createPlaylist({ name: "My playlist #3" });
    expect(library.createPlaylist({ name: "   " }).name).toBe("My playlist #4");
  });

  test("the list is newest first, with counts, length and up to 4 different covers", () => {
    const { library, clock } = memory();
    const shared = { artworkUrl: "https://example.test/shared.jpg" };
    const older = library.createPlaylist({ name: "Older" });
    clock.tick();
    const tracks = [song(1, shared), song(2, shared), song(3), song(4), song(5), song(6)];
    const newer = library.createPlaylist({ name: "Newer", tracks });
    const [first, second] = library.playlists();
    expect([first?.id, second?.id]).toEqual([newer.id, older.id]);
    expect(first?.trackIds).toEqual(ids(tracks));
    expect(first?.durationMs).toBe(21_000);
    expect(first?.covers).toEqual([
      shared.artworkUrl,
      song(3).artworkUrl,
      song(4).artworkUrl,
      song(5).artworkUrl,
    ]);
    expect(second).toMatchObject({ trackIds: [], durationMs: 0, covers: [] });
  });

  test("playlists made in the same millisecond still list newest first", () => {
    const { library } = memory();
    for (const name of ["First", "Second", "Third"]) library.createPlaylist({ name });
    expect(library.playlists().map((p) => p.name)).toEqual(["Third", "Second", "First"]);
  });

  test("playlists list newest first, however close together they were made", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(0, 0, 1, 1000), { maxLength: 12 }), (waits) => {
        const { library, clock } = memory();
        const names = waits.map((ms, n) => {
          clock.tick(ms);
          return library.createPlaylist({ name: `Mock List ${n}` }).name;
        });
        expect(library.playlists().map((p) => p.name)).toEqual(names.reverse());
      }),
      { numRuns: 30 },
    );
  });

  test("creating with songs leaves out repeats and stores when each went in", () => {
    const { library } = memory();
    const playlist = library.createPlaylist({ name: "Mix", tracks: [song(1), song(1), song(2)] });
    expect(playlist.tracks).toEqual([
      { track: song(1), addedAt: 1_000 },
      { track: song(2), addedAt: 1_000 },
    ]);
  });

  test("an imported playlist keeps where it came from", () => {
    const { library } = memory();
    const importedFrom = { youtubePlaylistId: "PLmock", importedAt: 42 };
    const { id } = library.createPlaylist({ name: "Imported", importedFrom });
    expect(library.playlist(id)?.importedFrom).toEqual(importedFrom);
  });

  test("importing saves the playlist with its source, and each song as a weak like only", () => {
    const db = openDatabase(":memory:");
    const library = createLibrary(db, () => 5_000);
    library.like(song(1), 10);
    const input = { name: "Mock Import", tracks: [song(1), song(2)], youtubePlaylistId: "PLmock" };
    const first = library.importPlaylist(input);
    const again = library.importPlaylist(input);

    expect(first.name).toBe("Mock Import");
    expect(first.importedFrom).toEqual({ youtubePlaylistId: "PLmock", importedAt: 5_000 });
    expect(first.tracks.map((t) => t.track)).toEqual([song(1), song(2)]);
    expect(again.id).not.toBe(first.id);
    expect(library.likes()).toEqual([{ track: song(1), addedAt: 10 }]);
    const signals = db
      .query("SELECT track_id, kind, at FROM feedback ORDER BY track_id, kind")
      .all() as { track_id: string; kind: string; at: number }[];
    expect(signals).toEqual([
      { track_id: song(1).id, kind: "import", at: 5_000 },
      { track_id: song(1).id, kind: "like", at: 10 },
      { track_id: song(2).id, kind: "import", at: 5_000 },
    ]);
    library.close();
    db.close();
  });

  test("adding appends new songs, skips ones already in, and can insert at a position", () => {
    const { library, clock } = memory();
    const { id } = library.createPlaylist({ name: "Mix", tracks: [song(1), song(3)] });
    clock.tick();
    expect(playlistOf(library.addTracks(id, [song(1), song(4)])).trackIds).toEqual(
      ids([song(1), song(3), song(4)]),
    );
    const undone = playlistOf(library.addTracks(id, [song(2)], 1, 7));
    expect(undone.trackIds).toEqual(ids([song(1), song(2), song(3), song(4)]));
    expect(undone.tracks[1]?.addedAt).toBe(7);
    expect(undone.updatedAt).toBe(2_000);
  });

  test("removing takes out the song at the position only when it is the expected song", () => {
    const { library } = memory();
    const { id } = library.createPlaylist({ name: "Mix", tracks: [song(1), song(2), song(3)] });
    expect(library.removeTrack(id, 1, song(3).id)).toEqual({ ok: false, error: "conflict" });
    expect(library.removeTrack(id, 9, song(3).id)).toEqual({ ok: false, error: "conflict" });
    expect(playlistOf(library.removeTrack(id, 1, song(2).id)).trackIds).toEqual(
      ids([song(1), song(3)]),
    );
  });

  test("moving puts the song at the new position only when it is the expected song", () => {
    const { library } = memory();
    const tracks = [song(1), song(2), song(3), song(4)];
    const { id } = library.createPlaylist({ name: "Mix", tracks });
    expect(library.moveTrack(id, 0, 3, song(2).id)).toEqual({ ok: false, error: "conflict" });
    expect(library.moveTrack(id, 0, 4, song(1).id)).toEqual({ ok: false, error: "conflict" });
    const moved = playlistOf(library.moveTrack(id, 0, 2, song(1).id));
    expect(moved.trackIds).toEqual(ids([song(2), song(3), song(1), song(4)]));
    expect(moved.tracks[2]?.addedAt).toBe(1_000);
  });

  test("renaming changes the name and the update time", () => {
    const { library, clock } = memory();
    const { id } = library.createPlaylist({ name: "Mix" });
    clock.tick();
    expect(playlistOf(library.renamePlaylist(id, "Road trip"))).toMatchObject({
      name: "Road trip",
      updatedAt: 2_000,
    });
  });

  test("deleting removes the playlist and its songs; deleting again is harmless", () => {
    const { library } = memory();
    const { id } = library.createPlaylist({ name: "Mix", tracks: [song(1)] });
    library.deletePlaylist(id);
    library.deletePlaylist(id);
    expect(library.playlist(id)).toBeNull();
    expect(library.playlists()).toEqual([]);
  });

  test("every edit to a missing playlist reports not-found", () => {
    const { library } = memory();
    const missing = "missing" as PlaylistId;
    const notFound: Edit = { ok: false, error: "not-found" };
    expect(library.renamePlaylist(missing, "x")).toEqual(notFound);
    expect(library.addTracks(missing, [song(1)])).toEqual(notFound);
    expect(library.removeTrack(missing, 0, song(1).id)).toEqual(notFound);
    expect(library.moveTrack(missing, 0, 0, song(1).id)).toEqual(notFound);
  });
});

describe("plays", () => {
  const report = (n: number, playedAt: number, patch: Partial<PlayReport> = {}): PlayReport => ({
    track: song(n),
    playedAt,
    msListened: 10_000,
    positionMs: 10_000,
    ended: false,
    ...patch,
  });

  test("repeated reports for one listen make one play: listened time and ended only grow", () => {
    const { library } = memory();
    library.recordPlay("play-0001", report(1, 100, { msListened: 30_000, positionMs: 30_000 }));
    library.recordPlay(
      "play-0001",
      report(1, 100, { msListened: 20_000, positionMs: 5_000, ended: true }),
    );
    library.recordPlay("play-0001", report(1, 100, { msListened: 25_000, positionMs: 6_000 }));
    expect(library.history(10).entries).toEqual([
      { id: "play-0001", track: song(1), playedAt: 100, msListened: 30_000, ended: true },
    ]);
    expect(library.lastPlay()).toEqual({ track: song(1), playedAt: 100, positionMs: 6_000 });
  });

  test("history is newest first and pages with the next cursor", () => {
    const { library } = memory();
    for (const n of [1, 2, 3]) library.recordPlay(`play-000${n}`, report(n, n * 100));
    const first = library.history(2);
    expect(first.entries.map((e) => e.playedAt)).toEqual([300, 200]);
    expect(first.next).toBe(200);
    const second = library.history(2, first.next ?? undefined);
    expect(second.entries.map((e) => e.playedAt)).toEqual([100]);
    expect(second.next).toBeNull();
  });

  test("paging through history shows every play once, however many share a millisecond", () => {
    const times = fc.array(fc.integer({ min: 0, max: 6 }), { maxLength: 20 });
    fc.assert(
      fc.property(times, fc.integer({ min: 1, max: 5 }), (startedAt, limit) => {
        const { library } = memory();
        for (const [i, at] of startedAt.entries())
          library.recordPlay(`play-${String(i).padStart(4, "0")}`, report(i, at));
        const seen: { id: string; playedAt: number }[] = [];
        for (let before: number | undefined; ; ) {
          const page = library.history(limit, before);
          seen.push(...page.entries);
          if (page.next === null) break;
          before = page.next;
        }
        expect(new Set(seen.map((e) => e.id)).size).toBe(startedAt.length);
        expect(seen.map((e) => e.playedAt)).toEqual([...startedAt].sort((a, b) => b - a));
      }),
    );
  });

  test("recently played lists each song once, the latest play first", () => {
    const { library } = memory();
    library.recordPlay("play-0001", report(1, 100));
    library.recordPlay("play-0002", report(2, 200));
    library.recordPlay("play-0003", report(1, 300));
    expect(ids(library.recent(10))).toEqual(ids([song(1), song(2)]));
    expect(ids(library.recent(1))).toEqual(ids([song(1)]));
  });

  test("there is no last play before the first song", () => {
    expect(memory().library.lastPlay()).toBeNull();
  });
});
