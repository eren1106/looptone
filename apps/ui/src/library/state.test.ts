import { describe, expect, test } from "bun:test";
import type { Playlist, PlaylistId, SavedTrack, Track, VideoId } from "@looptone/core";
import {
  initialLibrary,
  type LibraryAction,
  type LibraryState,
  libraryReducer,
  playlistsByTrack,
  snapshot,
} from "./state";

const song = (n: number): Track => ({
  videoId: `video_${String(n).padStart(5, "0")}` as VideoId,
  title: `Mock Song ${n}`,
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: n * 1000,
  artworkUrl: "",
  kind: "official-audio",
});

const saved = (n: number, addedAt: number): SavedTrack => ({ track: song(n), addedAt });
const run = (...actions: LibraryAction[]): LibraryState =>
  actions.reduce(libraryReducer, initialLibrary);
const likedIds = (s: LibraryState) => s.likes.map((l) => l.track.videoId);

describe("likes", () => {
  test("a new like goes first", () => {
    const s = run(
      { type: "loaded", likes: [saved(1, 100)], playlists: [] },
      { type: "like", saved: saved(2, 200) },
    );
    expect(s.status).toBe("ready");
    expect(likedIds(s)).toEqual([song(2).videoId, song(1).videoId]);
  });

  test("an undo that restores the old date puts the song back in its place", () => {
    const s = run(
      {
        type: "loaded",
        likes: [saved(3, 300), saved(2, 200), saved(1, 100)],
        playlists: [],
      },
      { type: "unlike", videoId: song(2).videoId },
      { type: "like", saved: saved(2, 200) },
    );
    expect(likedIds(s)).toEqual([song(3).videoId, song(2).videoId, song(1).videoId]);
  });

  test("the server's copy of a like replaces the optimistic one, never doubles it", () => {
    const s = run({ type: "like", saved: saved(1, 999) }, { type: "like", saved: saved(1, 100) });
    expect(s.likes).toEqual([saved(1, 100)]);
  });

  test("a library that failed to load says so, and loads again on retry", () => {
    expect(run({ type: "failed" }).status).toBe("error");
    expect(run({ type: "failed" }, { type: "reloading" }).status).toBe("loading");
  });
});

const ID = "playlist-a" as PlaylistId;
const OTHER = "playlist-b" as PlaylistId;

const playlist = (id: PlaylistId, name: string, songs: number[]): Playlist => ({
  id,
  name,
  trackIds: songs.map((n) => song(n).videoId),
  durationMs: songs.reduce((sum, n) => sum + n * 1000, 0),
  covers: [],
  createdAt: 1,
  updatedAt: 1,
  tracks: songs.map((n) => saved(n, n)),
});

const summaryOf = ({ tracks: _, ...summary }: Playlist) => summary;

/** A library with two playlists; the first was opened, so its songs are loaded too. */
const opened = (songs = [1, 2, 3]): LibraryState =>
  run(
    {
      type: "loaded",
      likes: [],
      playlists: [summaryOf(playlist(ID, "Mock Mix", songs)), summaryOf(playlist(OTHER, "B", []))],
    },
    { type: "playlist", playlist: playlist(ID, "Mock Mix", songs) },
  );

const songsIn = (s: LibraryState, id = ID) => s.details.get(id)?.tracks.map((t) => t.track.videoId);
const idsIn = (s: LibraryState, id = ID) => s.playlists.find((p) => p.id === id)?.trackIds;
const ids = (...songs: number[]) => songs.map((n) => song(n).videoId);

describe("playlists", () => {
  test("a playlist the list does not have yet is new and goes first", () => {
    const s = libraryReducer(opened(), {
      type: "playlist",
      playlist: playlist("playlist-c" as PlaylistId, "C", []),
    });
    expect(s.playlists.map((p) => p.name)).toEqual(["C", "Mock Mix", "B"]);
  });

  test("the server's copy of a listed playlist replaces it in place", () => {
    const s = libraryReducer(opened(), {
      type: "playlist",
      playlist: playlist(OTHER, "Renamed", [4]),
    });
    expect(s.playlists.map((p) => p.name)).toEqual(["Mock Mix", "Renamed"]);
    expect(songsIn(s, OTHER)).toEqual(ids(4));
  });

  test("a rename shows in the list and on the playlist's screen at once", () => {
    const s = libraryReducer(opened(), {
      type: "edit",
      id: ID,
      edit: { kind: "rename", name: "New" },
    });
    expect(s.playlists[0]?.name).toBe("New");
    expect(s.details.get(ID)?.name).toBe("New");
  });

  test("adding puts the songs at the position and leaves out songs already there", () => {
    const s = libraryReducer(opened(), {
      type: "edit",
      id: ID,
      edit: { kind: "add", tracks: [saved(9, 9), saved(2, 2)], position: 1 },
    });
    expect(songsIn(s)).toEqual(ids(1, 9, 2, 3));
    expect(idsIn(s)).toEqual(ids(1, 9, 2, 3));
  });

  test("adding to a playlist that was never opened updates its song list", () => {
    const s = libraryReducer(opened(), {
      type: "edit",
      id: OTHER,
      edit: { kind: "add", tracks: [saved(5, 5)] },
    });
    expect(idsIn(s, OTHER)).toEqual(ids(5));
    expect(s.details.has(OTHER)).toBe(false);
  });

  test("removing and moving change the songs only when the song is where the edit says", () => {
    const removed = libraryReducer(opened(), {
      type: "edit",
      id: ID,
      edit: { kind: "remove", position: 1, videoId: song(2).videoId },
    });
    expect(songsIn(removed)).toEqual(ids(1, 3));
    const moved = libraryReducer(opened(), {
      type: "edit",
      id: ID,
      edit: { kind: "move", from: 0, to: 2, videoId: song(1).videoId },
    });
    expect(songsIn(moved)).toEqual(ids(2, 3, 1));
    expect(idsIn(moved)).toEqual(ids(2, 3, 1));
    const stale = libraryReducer(opened(), {
      type: "edit",
      id: ID,
      edit: { kind: "remove", position: 1, videoId: song(3).videoId },
    });
    expect(songsIn(stale)).toEqual(ids(1, 2, 3));
  });

  test("a deleted playlist leaves the list, and a failed delete puts it back in its place", () => {
    const before = opened();
    const deleted = libraryReducer(before, { type: "deleted", id: ID });
    expect(deleted.playlists.map((p) => p.id)).toEqual([OTHER]);
    expect(deleted.details.has(ID)).toBe(false);
    const restored = libraryReducer(deleted, {
      type: "restore",
      id: ID,
      snapshot: snapshot(before, ID),
    });
    expect(restored.playlists).toEqual(before.playlists);
    expect(restored.details.get(ID)).toEqual(before.details.get(ID));
  });

  test("a failed edit restores the playlist as it was before the edit", () => {
    const before = opened();
    const edited = libraryReducer(before, {
      type: "edit",
      id: ID,
      edit: { kind: "move", from: 2, to: 0, videoId: song(3).videoId },
    });
    const restored = libraryReducer(edited, {
      type: "restore",
      id: ID,
      snapshot: snapshot(before, ID),
    });
    expect(songsIn(restored)).toEqual(ids(1, 2, 3));
    expect(restored.playlists).toEqual(before.playlists);
  });
});

test("each song lists the playlists that hold it, in list order", () => {
  const s = run({
    type: "loaded",
    likes: [],
    playlists: [summaryOf(playlist(ID, "Mock Mix", [1, 2])), summaryOf(playlist(OTHER, "B", [2]))],
  });
  const byTrack = playlistsByTrack(s.playlists);
  expect(byTrack.get(song(2).videoId)?.map((p) => p.name)).toEqual(["Mock Mix", "B"]);
  expect(byTrack.get(song(1).videoId)?.map((p) => p.name)).toEqual(["Mock Mix"]);
  expect(byTrack.has(song(3).videoId)).toBe(false);
});
