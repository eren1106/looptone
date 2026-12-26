// The screen shows a playlist edit before the server has it, so both must make the same edit.
import { expect, test } from "bun:test";
import type { Playlist, Track, TrackId } from "@looptone/core";
import * as fc from "fast-check";
import {
  initialLibrary,
  type LibraryState,
  libraryReducer,
  type PlaylistEdit,
} from "../../ui/src/library/state";
import { openDatabase } from "./db";
import { createLibrary } from "./library";

const song = (n: number): Track => ({
  id: `video_${String(n).padStart(5, "0")}` as TrackId,
  title: `Mock Song ${n}`,
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: n * 1000,
  artworkUrl: "",
  kind: "official-audio",
});

const at = fc.nat(9);
const edits = fc.oneof(
  fc.record({ kind: fc.constant("add"), songs: fc.array(fc.nat(11), { maxLength: 3 }), at }),
  fc.record({ kind: fc.constant("append"), songs: fc.array(fc.nat(11), { maxLength: 3 }), at }),
  fc.record({ kind: fc.constant("remove"), songs: fc.constant([]), at }),
  fc.record({ kind: fc.constant("move"), songs: fc.tuple(fc.nat(9)), at }),
);

test("the edit on screen is the edit the server stores, and positions never have gaps", () => {
  const first = fc.uniqueArray(fc.nat(11), { maxLength: 8 });
  fc.assert(
    fc.property(first, fc.array(edits, { maxLength: 12 }), (start, steps) => {
      const db = openDatabase(":memory:");
      const library = createLibrary(db);
      const { id } = library.createPlaylist({ tracks: start.map(song) });
      let stored = library.playlist(id) as Playlist;
      let screen: LibraryState = libraryReducer(initialLibrary, {
        type: "playlist",
        playlist: stored,
      });
      for (const { kind, songs, at } of steps) {
        // The song the user points at. Past the end it is one that isn't there: both must refuse.
        const trackId = stored.trackIds[at] ?? song(99).id;
        const tracks = songs.map(song);
        const saved = tracks.map((track) => ({ track, addedAt: 5 }));
        let edit: PlaylistEdit;
        if (kind === "add") {
          edit = { kind: "add", tracks: saved, position: at };
          library.addTracks(id, tracks, at, 5);
        } else if (kind === "append") {
          edit = { kind: "add", tracks: saved };
          library.addTracks(id, tracks, undefined, 5);
        } else if (kind === "remove") {
          edit = { kind: "remove", position: at, trackId };
          library.removeTrack(id, at, trackId);
        } else {
          edit = { kind: "move", from: at, to: songs[0] ?? 0, trackId };
          library.moveTrack(id, at, songs[0] ?? 0, trackId);
        }
        screen = libraryReducer(screen, { type: "edit", id, edit });
        stored = library.playlist(id) as Playlist;
        expect(screen.playlists[0]?.trackIds).toEqual(stored.trackIds);
        expect(screen.details.get(id)?.tracks).toEqual(stored.tracks);
        const rows = db.query("SELECT position FROM playlist_tracks ORDER BY position").all();
        expect(rows).toEqual(stored.trackIds.map((_, position) => ({ position })));
      }
      library.close();
      db.close();
    }),
    { numRuns: 200 },
  );
});
