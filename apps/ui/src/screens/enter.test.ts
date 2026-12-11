import { describe, expect, test } from "bun:test";
import type { SearchResults, Track, TrackId } from "@looptone/core";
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
  topArtist: null,
};

/** Run the action on a fresh player, or on one that already plays a song. */
function after(shift: boolean, playing: boolean) {
  const start = playing
    ? playerReducer(initialPlayer, { type: "playNow", tracks: [track("now")], start: 0 })
    : initialPlayer;
  const enter = enterAction(results, shift, playing);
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
    expect(enterAction({ songs: [], artists: [], topArtist: null }, false, false)).toBeNull();
  });
});
