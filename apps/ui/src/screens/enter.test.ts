import type { Artist, SearchResults, Track, TrackId } from "@looptone/core";
import { describe, expect, test } from "vitest";
import { initialPlayer, playerReducer, queueView } from "../player/player";
import { enterAction } from "./enter";

const track = (title: string): Track => ({
  id: title.padEnd(11, "_") as TrackId,
  title,
  artists: [{ id: "", name: "Test Artist" }],
  durationMs: 0,
  artworkUrl: "",
  kind: "official-audio",
});

const results: SearchResults = {
  songs: ["one", "two", "three", "four", "five", "six"].map(track),
  artists: [],
  artistsFailed: false,
  topArtist: null,
};

const mockArtist: Artist = {
  id: "UCmock",
  name: "Mock Artist",
  artworkUrl: "",
  topSongs: ["hit one", "hit two", "hit three"].map(track),
  albums: [],
  playlists: [],
};

/** A search whose top result is Mock Artist. Its songs list is not what the artist card plays. */
const artistResults: SearchResults = { ...results, topArtist: mockArtist };

/** Run the action on a fresh player, or on one that already plays a song. */
function after(shift: boolean, playing: boolean, search = results, artist: Artist | null = null) {
  const start = playing
    ? playerReducer(initialPlayer, { type: "playNow", tracks: [track("now")], start: 0 })
    : initialPlayer;
  const enter = enterAction(search, shift, playing, artist);
  if (!enter) throw new Error("expected an action");
  const state = playerReducer(start, enter.action);
  return { message: enter.message, view: queueView(state) };
}

describe("Enter in search", () => {
  test("plays the top result, with the rest of the listed songs queued after it", () => {
    const { message, view } = after(false, true);
    expect(view.now?.title).toBe("one");
    expect(view.fromYou.map((e) => e.track.title)).toEqual(["two", "three", "four"]);
    expect(message).toBe("Playing one");
  });

  test("with Shift adds the top result after what is playing", () => {
    const { message, view } = after(true, true);
    expect(view.now?.title).toBe("now");
    expect(view.fromYou.map((e) => e.track.title)).toEqual(["one"]);
    expect(message).toBe("Added one to your queue");
  });

  test("with Shift and nothing playing starts the song, and says so", () => {
    const { message, view } = after(true, false);
    expect(view.now?.title).toBe("one");
    expect(message).toBe("Playing one");
  });

  test("does nothing when no song matched", () => {
    expect(enterAction({ ...results, songs: [] }, false, false)).toBeNull();
  });

  test("with an artist on top plays the artist's top songs, like the card's Play button", () => {
    const { message, view } = after(false, true, artistResults, mockArtist);
    expect(view.now?.title).toBe("hit one");
    expect(view.fromYou.map((e) => e.track.title)).toEqual(["hit two", "hit three"]);
    expect(message).toBe("Playing Mock Artist");
  });

  test("with an artist on top and Shift adds the artist's top songs after what is playing", () => {
    const { message, view } = after(true, true, artistResults, mockArtist);
    expect(view.now?.title).toBe("now");
    expect(view.fromYou.map((e) => e.track.title)).toEqual(["hit one", "hit two", "hit three"]);
    expect(message).toBe("Added Mock Artist's top songs to your queue");
  });

  test("with an artist on top, Shift and nothing playing starts the top songs", () => {
    const { message, view } = after(true, false, artistResults, mockArtist);
    expect(view.now?.title).toBe("hit one");
    expect(message).toBe("Playing Mock Artist");
  });

  test("does nothing when the top artist has no songs", () => {
    expect(enterAction(artistResults, false, false, { ...mockArtist, topSongs: [] })).toBeNull();
  });
});
