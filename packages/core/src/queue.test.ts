import { describe, expect, test } from "bun:test";
import {
  append,
  appendAutoplay,
  current,
  emptyQueue,
  ended,
  jumpTo,
  move,
  needsAutoplay,
  next,
  playNext,
  playNow,
  previous,
  type Queue,
  remove,
  replaceCurrent,
  setLoop,
  setRepeat,
  setShuffle,
  upcoming,
} from "./queue";
import type { Track, VideoId } from "./types";

const track = (id: string): Track => ({
  id: id.padEnd(11, "x") as VideoId,
  title: id,
  artists: [{ id: "a", name: "Mock Artist" }],
  durationMs: 180_000,
  artworkUrl: "",
  kind: "official-audio",
});

const [a, b, c, d] = ["a", "b", "c", "d"].map(track) as [Track, Track, Track, Track];
const titles = (tracks: Track[]) => tracks.map((t) => t.title);
const playOrder = (q: Queue) => q.order.map((i) => q.items[i]?.title);
/** A fixed "random" so that shuffle is repeatable in tests. */
const seeded = () => {
  let s = 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
};

describe("playing", () => {
  test("an empty queue has no current track and next stops", () => {
    expect(current(emptyQueue)).toBeNull();
    expect(next(emptyQueue).play).toBe("stop");
  });

  test("playNow starts at the chosen track", () => {
    expect(current(playNow(emptyQueue, [a, b, c], 1))).toBe(b);
  });

  test("next walks the queue and stops at the end when repeat is off", () => {
    let q = playNow(emptyQueue, [a, b]);
    const step = next(q);
    q = step.queue;
    expect([step.play, current(q)]).toEqual(["track", b]);
    expect(next(q)).toEqual({ queue: q, play: "stop" });
  });

  test("repeat all goes back to the first track", () => {
    const q = setRepeat(playNow(emptyQueue, [a, b], 1), "all");
    expect(current(next(q).queue)).toBe(a);
  });

  test("repeat one restarts the track when it ends, but next still skips", () => {
    const q = setRepeat(playNow(emptyQueue, [a, b]), "one");
    expect(ended(q).play).toBe("restart");
    expect(current(next(q).queue)).toBe(b);
  });

  test("previous restarts the track after 3 s and goes back before that", () => {
    const q = playNow(emptyQueue, [a, b], 1);
    expect(previous(q, 3500).play).toBe("restart");
    expect(current(previous(q, 1000).queue)).toBe(a);
  });

  test("previous on the first track restarts it, or wraps when repeat is all", () => {
    const q = playNow(emptyQueue, [a, b]);
    expect(previous(q, 0).play).toBe("restart");
    expect(current(previous(setRepeat(q, "all"), 0).queue)).toBe(b);
  });

  test("a looping list starts over at both ends, even with repeat off", () => {
    const q = setLoop(playNow(emptyQueue, [a, b, c], 2), true);
    expect(current(ended(q).queue)).toBe(a);
    expect(current(previous(jumpTo(q, 0).queue, 0).queue)).toBe(c);
    expect(titles(upcoming(q, 2))).toEqual(["a", "b"]);
    expect(needsAutoplay(q)).toBe(false);
  });

  test("the next list played does not loop", () => {
    const q = playNow(setLoop(playNow(emptyQueue, [a, b]), true), [c, d], 1);
    expect(q.loop).toBe(false);
    expect(next(q).play).toBe("stop");
  });

  test("jumpTo plays the chosen queue entry", () => {
    expect(current(jumpTo(playNow(emptyQueue, [a, b, c]), 2).queue)).toBe(c);
  });
});

describe("adding", () => {
  test("append adds to the end and starts an empty queue", () => {
    const q = append(emptyQueue, [a, b]);
    expect(current(q)).toBe(a);
    expect(playOrder(append(q, [c]))).toEqual(["a", "b", "c"]);
  });

  test("playNext puts the track right after the current one", () => {
    const q = playNext(playNow(emptyQueue, [a, b, c]), d);
    expect(playOrder(q)).toEqual(["a", "d", "b", "c"]);
    expect(current(next(q).queue)).toBe(d);
  });
});

describe("shuffle", () => {
  test("turning shuffle on keeps the current track playing and first in order", () => {
    const q = setShuffle(playNow(emptyQueue, [a, b, c, d], 2), true, seeded());
    expect(current(q)).toBe(c);
    expect(q.position).toBe(0);
    expect(playOrder(q).sort()).toEqual(["a", "b", "c", "d"]);
  });

  test("turning shuffle off returns to the added order at the same track", () => {
    const on = setShuffle(playNow(emptyQueue, [a, b, c, d], 2), true, seeded());
    const off = setShuffle(next(on).queue, false);
    expect(playOrder(off)).toEqual(["a", "b", "c", "d"]);
    expect(current(off)).toBe(current(next(on).queue));
  });

  test("playNow with shuffle on starts at the chosen track", () => {
    const q = playNow(setShuffle(emptyQueue, true), [a, b, c, d], 3, seeded());
    expect(current(q)).toBe(d);
    expect(q.position).toBe(0);
  });
});

describe("editing", () => {
  test("removing a track before the current one keeps the current track", () => {
    const q = remove(playNow(emptyQueue, [a, b, c], 2), 0);
    expect(current(q)).toBe(c);
    expect(playOrder(q)).toEqual(["b", "c"]);
  });

  test("removing the current track makes the next one current", () => {
    expect(current(remove(playNow(emptyQueue, [a, b, c], 1), 1))).toBe(c);
    expect(current(remove(playNow(emptyQueue, [a, b], 1), 1))).toBe(a);
    expect(current(remove(playNow(emptyQueue, [a]), 0))).toBeNull();
  });

  test("replaceCurrent swaps the current track in place under shuffle", () => {
    const q = next(setShuffle(playNow(emptyQueue, [a, b, c, d]), true, seeded())).queue;
    const upload = track("upload");
    const swapped = replaceCurrent(q, upload);
    expect(current(swapped)).toBe(upload);
    expect(swapped.order).toEqual(q.order);
    expect(swapped.position).toBe(q.position);
  });

  test("move reorders without changing the current track", () => {
    const q = move(playNow(emptyQueue, [a, b, c, d], 1), 3, 0);
    expect(playOrder(q)).toEqual(["d", "a", "b", "c"]);
    expect(current(q)).toBe(b);
  });
});

describe("looking ahead", () => {
  test("upcoming lists the next tracks for URL fetching", () => {
    const q = playNow(emptyQueue, [a, b, c, d]);
    expect(titles(upcoming(q, 2))).toEqual(["b", "c"]);
    expect(titles(upcoming(jumpTo(q, 3).queue, 2))).toEqual([]);
  });

  test("upcoming wraps with repeat all and is empty with repeat one", () => {
    const q = playNow(emptyQueue, [a, b, c], 2);
    expect(titles(upcoming(setRepeat(q, "all"), 2))).toEqual(["a", "b"]);
    expect(titles(upcoming(setRepeat(playNow(emptyQueue, [a, b]), "all"), 5))).toEqual(["b"]);
    expect(upcoming(setRepeat(q, "one"), 2)).toEqual([]);
  });

  test("autoplay asks for more tracks near the end of the queue", () => {
    const q = playNow(emptyQueue, [a, b, c, d]);
    expect(needsAutoplay(q)).toBe(false);
    expect(needsAutoplay(jumpTo(q, 2).queue)).toBe(true);
    expect(needsAutoplay(setRepeat(jumpTo(q, 3).queue, "all"))).toBe(false);
  });

  test("autoplay suggestions skip tracks already in the queue", () => {
    const q = appendAutoplay(playNow(emptyQueue, [a, b]), [b, c, c, d]);
    expect(playOrder(q)).toEqual(["a", "b", "c", "d"]);
  });
});
