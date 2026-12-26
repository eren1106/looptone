import { describe, expect, spyOn, test } from "bun:test";
import { current, type Track, type TrackId } from "@looptone/core";
import {
  initialPlayer,
  MAX_FAILURES,
  type PlayerAction,
  type PlayerState,
  playerReducer,
  queueView,
} from "./player";

const track = (name: string): Track => ({
  id: name.padEnd(11, "_") as TrackId,
  title: name,
  artists: [{ id: "", name: "Test Artist" }],
  durationMs: 200_000,
  artworkUrl: "",
  kind: "official-audio",
});

const run = (...actions: PlayerAction[]): PlayerState =>
  actions.reduce(playerReducer, initialPlayer);

const titles = (entries: { track: Track }[]) => entries.map((e) => e.track.title);
const started = (s: PlayerState) => (s.cue.kind === "start" ? s.cue.track.title : null);

const [a, b, c] = [track("a"), track("b"), track("c")];
const [x, y] = [track("x"), track("y")];
const suggest = (...tracks: Track[]) => tracks.map((t) => ({ track: t, why: "Mock reason" }));

describe("playing", () => {
  test("playNow starts the chosen track, at the saved position when one is given", () => {
    const s = run({ type: "playNow", tracks: [a, b, c], start: 1, fromMs: 42_000 });
    expect(s.cue).toMatchObject({ kind: "start", track: b, fromMs: 42_000 });
    expect(titles(queueView(s).fromYou)).toEqual(["c"]);
  });

  test("the next song starts by itself when one ends", () => {
    const s = run({ type: "playNow", tracks: [a, b], start: 0 }, { type: "ended" });
    expect(started(s)).toBe("b");
  });

  test("the last song ending with nothing after it stops playback", () => {
    const s = run({ type: "playNow", tracks: [a], start: 0 }, { type: "ended" });
    expect(s.cue.kind).toBe("stop");
  });

  test("a list played to loop starts over after its last song", () => {
    const s = run({ type: "playNow", tracks: [a, b], start: 1, loop: true }, { type: "ended" });
    expect(started(s)).toBe("a");
  });

  test("every start is a new cue, so restarting the same song plays it again", () => {
    const first = run({ type: "playNow", tracks: [a], start: 0 });
    const again = playerReducer(first, { type: "previous", positionMs: 10_000 });
    expect(started(again)).toBe("a");
    expect(again.cue.seq).not.toBe(first.cue.seq);
  });

  test("previous early in a song goes back one song", () => {
    const s = run(
      { type: "playNow", tracks: [a, b], start: 1 },
      { type: "previous", positionMs: 1_000 },
    );
    expect(started(s)).toBe("a");
  });

  test("adding a song to an empty queue starts it", () => {
    expect(started(run({ type: "append", tracks: [a] }))).toBe("a");
  });

  test("adding a song while one plays leaves the playing song alone", () => {
    const playing = run({ type: "playNow", tracks: [a], start: 0 });
    const s = playerReducer(playing, { type: "append", tracks: [b] });
    expect(s.cue).toBe(playing.cue);
    expect(titles(queueView(s).fromYou)).toEqual(["b"]);
  });
});

describe("autoplay suggestions", () => {
  const withSuggestions = () =>
    run(
      { type: "playNow", tracks: [a], start: 0 },
      { type: "suggestions", after: a.id, suggestions: suggest(x, y) },
    );

  test("suggestions play after the user's songs and show apart from them", () => {
    const s = withSuggestions();
    expect(titles(queueView(s).fromYou)).toEqual([]);
    expect(titles(queueView(s).suggested)).toEqual(["x", "y"]);
    expect(started(playerReducer(s, { type: "ended" }))).toBe("x");
  });

  test("a song the user adds plays before the suggestions", () => {
    const s = playerReducer(withSuggestions(), { type: "append", tracks: [b] });
    expect(titles(queueView(s).fromYou)).toEqual(["b"]);
    expect(titles(queueView(s).suggested)).toEqual(["x", "y"]);
    expect(started(playerReducer(s, { type: "ended" }))).toBe("b");
  });

  test("shuffle keeps the user's songs ahead of the suggestions", () => {
    // With random() at 0, the core shuffle puts a suggestion first. The player must undo that.
    const random = spyOn(Math, "random").mockReturnValue(0);
    let s = playerReducer(withSuggestions(), { type: "append", tracks: [b, c] });
    s = playerReducer(s, { type: "shuffle", on: true });
    random.mockRestore();
    expect(titles(queueView(s).fromYou).sort()).toEqual(["b", "c"]);
    expect(titles(queueView(s).suggested).sort()).toEqual(["x", "y"]);
    expect(["b", "c"]).toContain(started(playerReducer(s, { type: "next" })) ?? "");
  });

  test("turning autoplay off removes the suggestions that have not played", () => {
    const s = playerReducer(withSuggestions(), { type: "autoplay", on: false });
    expect(queueView(s).suggested).toEqual([]);
    expect(playerReducer(s, { type: "ended" }).cue.kind).toBe("stop");
  });

  test("suggestions that arrive after autoplay was turned off are ignored", () => {
    const s = run(
      { type: "playNow", tracks: [a], start: 0 },
      { type: "autoplay", on: false },
      { type: "suggestions", after: a.id, suggestions: suggest(x) },
    );
    expect(queueView(s).suggested).toEqual([]);
  });

  test("suggestions for a song that made way for a playlist stay out of the playlist", () => {
    const playlist = run(
      { type: "playNow", tracks: [a], start: 0 },
      { type: "playNow", tracks: [b, c], start: 1, loop: true },
    );
    const late = { type: "suggestions", after: a.id, suggestions: suggest(x, y) } as const;
    expect(playerReducer(playlist, late)).toBe(playlist);
  });

  test("a new queue forgets the old suggestions", () => {
    const s = playerReducer(withSuggestions(), { type: "playNow", tracks: [b, x], start: 0 });
    expect(titles(queueView(s).fromYou)).toEqual(["x"]);
  });
});

describe("a stream that fails", () => {
  test("shows which song failed and plays the next one", () => {
    const s = run(
      { type: "playNow", tracks: [a, b], start: 0 },
      { type: "streamFailed", track: a },
    );
    expect(started(s)).toBe("b");
    expect(s.error?.text).toBe(`Couldn't play "a". Playing the next song.`);
  });

  test("stops when there is no next song", () => {
    const s = run({ type: "playNow", tracks: [a], start: 0 }, { type: "streamFailed", track: a });
    expect(s.cue.kind).toBe("stop");
    expect(s.error?.text).toBe(`Couldn't play "a".`);
  });

  test("a failure from a song that is no longer current changes nothing", () => {
    const playing = run({ type: "playNow", tracks: [a, b], start: 1 });
    expect(playerReducer(playing, { type: "streamFailed", track: a })).toBe(playing);
  });

  test(`stops after ${MAX_FAILURES} failures in a row instead of skipping the whole queue`, () => {
    const tracks = Array.from({ length: MAX_FAILURES + 2 }, (_, i) => track(`t${i}`));
    let s = run({ type: "playNow", tracks, start: 0 });
    for (let i = 0; i < MAX_FAILURES; i++) {
      const failing = current(s.queue);
      if (failing) s = playerReducer(s, { type: "streamFailed", track: failing });
    }
    expect(s.cue.kind).toBe("stop");
    expect(s.error?.text).toContain("Downloaded songs play offline");
  });

  test("a song that plays resets the count", () => {
    let s = run({ type: "playNow", tracks: [a, b, c, x], start: 0 });
    s = playerReducer(s, { type: "streamFailed", track: a });
    s = playerReducer(s, { type: "playing" });
    s = playerReducer(s, { type: "streamFailed", track: b });
    s = playerReducer(s, { type: "streamFailed", track: c });
    expect(started(s)).toBe("x");
  });
});

describe("the queue panel", () => {
  test("removing an upcoming song takes it out of the queue", () => {
    let s = run({ type: "playNow", tracks: [a, b, c], start: 0 });
    const entry = queueView(s).fromYou.find((e) => e.track === b);
    if (entry) s = playerReducer(s, { type: "remove", index: entry.index });
    expect(titles(queueView(s).fromYou)).toEqual(["c"]);
  });

  test("clicking an upcoming song plays it", () => {
    let s = run({ type: "playNow", tracks: [a, b, c], start: 0 });
    const entry = queueView(s).fromYou.find((e) => e.track === c);
    if (entry) s = playerReducer(s, { type: "jumpTo", index: entry.index });
    expect(started(s)).toBe("c");
  });
});
