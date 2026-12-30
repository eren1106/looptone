import { current, type Track, type TrackId } from "@looptone/core";
import { describe, expect, test, vi } from "vitest";
import {
  initialPlayer,
  MAX_FAILURES,
  type PlayerAction,
  type PlayerState,
  playerReducer,
  queueView,
  restorePlayer,
  toSaved,
  waiting,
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

describe("the songs before this one", () => {
  const album = { id: "MPREmock", name: "Mock Album" };
  const [one, two, three] = [a, b, c].map((t) => ({ ...t, album })) as [Track, Track, Track];
  const earlier = (s: PlayerState) => titles(queueView(s).earlier);

  test("an album shows them, and clicking one plays it", () => {
    const s = run({ type: "playNow", tracks: [one, two, three], start: 2 });
    expect(earlier(s)).toEqual(["a", "b"]);
    const index = queueView(s).earlier[1]?.index ?? -1;
    const back = playerReducer(s, { type: "jumpTo", index });
    expect(started(back)).toBe("b");
    expect(earlier(back)).toEqual(["a"]);
    expect(titles(queueView(back).fromYou)).toEqual(["c"]);
  });

  test("a song added to an album does not hide them", () => {
    const s = run(
      { type: "playNow", tracks: [one, two], start: 1 },
      { type: "append", tracks: [x] },
      { type: "next" },
    );
    expect(earlier(s)).toEqual(["a", "b"]);
  });

  test("a second, longer album added to the queue keeps them", () => {
    const other = { id: "MPREother", name: "Mock Other" };
    const longer = ["d", "e", "f"].map((name) => ({ ...track(name), album: other }));
    const s = run(
      { type: "playNow", tracks: [one, two], start: 1 },
      { type: "append", tracks: longer },
    );
    expect(earlier(s)).toEqual(["a"]);
    expect(earlier(playerReducer(s, { type: "jumpTo", index: 3 }))).toEqual(["a", "b", "d"]);
  });

  test("a mixed list, and a suggestion after an album, do not show them", () => {
    expect(earlier(run({ type: "playNow", tracks: [one, x, y], start: 2 }))).toEqual([]);
    const s = run(
      { type: "playNow", tracks: [one, two], start: 1 },
      { type: "suggestions", after: two.id, suggestions: suggest(x) },
      { type: "next" },
    );
    expect(started(s)).toBe("x");
    expect(earlier(s)).toEqual([]);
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
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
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

  test("clearing leaves the song that plays and the suggestions, and can be undone", () => {
    let s = run({ type: "playNow", tracks: [a, b, c], start: 1, loop: true });
    s = playerReducer(s, { type: "append", tracks: [x] });
    const cleared = playerReducer(s, { type: "clear" });
    expect(cleared.queue.items).toEqual([b]);
    // The list is gone, so it doesn't loop: autoplay can go on after the song.
    expect(cleared.queue.loop).toBe(false);
    expect(cleared.cue).toBe(s.cue);
    expect(playerReducer(cleared, { type: "unclear", before: s })).toEqual(s);

    const suggestions = [{ track: y, why: "Mock reason" }];
    const more = playerReducer(cleared, { type: "suggestions", after: b.id, suggestions });
    const again = playerReducer(playerReducer(more, { type: "append", tracks: [c] }), {
      type: "clear",
    });
    expect(titles(queueView(again).suggested)).toEqual(["y"]);
    expect(queueView(again).fromYou).toEqual([]);

    // Another list plays by the time of the undo.
    const other = playerReducer(cleared, { type: "playNow", tracks: [y], start: 0 });
    expect(playerReducer(other, { type: "unclear", before: s })).toBe(other);
  });

  test("moving an upcoming song changes what plays next, never what plays now", () => {
    const s = run({ type: "playNow", tracks: [a, b, c], start: 0 });
    const moved = playerReducer(s, { type: "move", from: 2, to: 1 });
    expect(titles(queueView(moved).fromYou)).toEqual(["c", "b"]);
    expect(moved.cue).toBe(s.cue);
    expect(started(playerReducer(moved, { type: "next" }))).toBe("c");
    expect(playerReducer(s, { type: "move", from: 0, to: 2 })).toBe(s);
  });

  test("songs dropped among the next ones play there, in their order", () => {
    const s = run({ type: "playNow", tracks: [a, b, c], start: 0 });
    const at = (at: number) =>
      titles(queueView(playerReducer(s, { type: "append", tracks: [x, y], at })).fromYou);
    expect(at(1)).toEqual(["x", "y", "b", "c"]);
    expect(at(2)).toEqual(["b", "x", "y", "c"]);
    // Its place has been played by now.
    expect(at(0)).toEqual(["b", "c", "x", "y"]);
  });

  test("clicking an upcoming song plays it", () => {
    let s = run({ type: "playNow", tracks: [a, b, c], start: 0 });
    const entry = queueView(s).fromYou.find((e) => e.track === c);
    if (entry) s = playerReducer(s, { type: "jumpTo", index: entry.index });
    expect(started(s)).toBe("c");
  });
});

describe("opening the app again", () => {
  const before = run(
    { type: "shuffle", on: true },
    { type: "playNow", tracks: [a, b], start: 1 },
    { type: "suggestions", after: b.id, suggestions: suggest(x) },
  );
  const after = restorePlayer(toSaved(before));

  test("brings back the queue, shuffle and what was suggested", () => {
    expect(after.queue).toEqual(before.queue);
    expect(queueView(after)).toEqual(queueView(before));
  });

  test("plays nothing until the song waiting there is started, from where it stopped", () => {
    expect(after.cue.kind).toBe("stop");
    expect(waiting(after)).toEqual(b);
    const s = playerReducer(after, { type: "resume", fromMs: 42_000 });
    expect(s.cue).toMatchObject({ kind: "start", track: b, fromMs: 42_000 });
    expect(waiting(s)).toBeNull();
  });

  test("the last song still waits after next, which has nowhere to go", () => {
    const last = restorePlayer(toSaved(run({ type: "playNow", tracks: [a, b], start: 1 })));
    const s = playerReducer(last, { type: "next" });
    expect(s.cue.kind).toBe("stop");
    expect(waiting(s)).toEqual(b);
  });
});
