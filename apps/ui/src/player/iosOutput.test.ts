import type { Track, TrackId } from "@looptone/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type IosCommand,
  type IosEvent,
  type IosMessage,
  IosOutput,
  type IosSound,
} from "./iosOutput";

/** A stand-in for karaokeStore.ts: the song made without its singer, if any. */
const karaoke = vi.hoisted(() => ({
  state: { on: null as string | null, singer: 0 },
  live: null as { track: { id: string } } | null,
  changed: () => {},
}));
vi.mock("./karaokeStore", () => ({
  followSpot: () => {},
  getKaraoke: () => karaoke.state,
  liveKaraoke: (id: string) => (karaoke.live?.track.id === id ? karaoke.live : null),
  subscribeKaraoke: (listener: () => void) => {
    karaoke.changed = listener;
    return () => {};
  },
}));

const song = (id: string): Track => ({
  id: id as TrackId,
  title: `Mock ${id}`,
  artists: [{ id: "mock-artist", name: "Mock Artist" }],
  durationMs: 200_000,
  artworkUrl: "",
  kind: "official-audio",
});
const [a, b] = [song("aaaaaaaaaaa"), song("bbbbbbbbbbb")];

let sent: IosMessage[] = [];
let sounds: IosSound[] = [];
let audio: IosOutput;
let events: string[] = [];
const skipped = vi.fn();

const HEARD = ["play", "pause", "playing", "waiting", "ended", "error", "durationchange"];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
  sent = [];
  sounds = [];
  Object.assign(karaoke, { state: { on: null, singer: 0 }, live: null });
  events = [];
  audio = new IosOutput(
    1,
    0,
    async (message) => sent.push(message),
    async (sound) => sounds.push(sound),
  );
  for (const name of HEARD) audio.addEventListener(name, () => events.push(name));
  audio.connect(skipped);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const tell = (event: IosEvent) => window.looptonePlayer?.(event);
const state = (change: Partial<Extract<IosEvent, { type: "state" }>>) =>
  tell({
    type: "state",
    seq: 1000,
    id: a.id,
    playing: true,
    waiting: false,
    position: 0,
    duration: 200,
    failed: false,
    ...change,
  });
const commands = async (type: IosCommand["type"]) => {
  await vi.advanceTimersByTimeAsync(0);
  return sent.map((m) => m.command).filter((c) => c.type === type);
};

test("a song is loaded, then played, in that order", async () => {
  expect(audio.load(a, 5000)).toBe(true);
  audio.play();
  expect(await commands("load")).toMatchObject([
    { song: { url: `/stream/${a.id}`, artist: "Mock Artist" }, fromS: 5 },
  ]);
  const order = sent.map((m) => m.command.type);
  expect(order.indexOf("load")).toBeLessThan(order.indexOf("play"));
  expect(sent.map((m) => m.seq)).toEqual(sent.map((_, i) => i + 1));
  expect(audio.paused).toBe(false);
  state({ position: 5 });
  expect(events).toEqual(["play", "playing"]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(audio.currentTime).toBeCloseTo(7, 1);
});

test("what the app said before the last command is ignored", () => {
  audio.load(a, 0);
  audio.play();
  state({ seq: 1, playing: false });
  expect(audio.paused).toBe(false);
  state({ playing: false, position: 3 });
  expect(audio.paused).toBe(true);
  expect(audio.currentTime).toBe(3);
});

test("the next song follows by itself, and the queue does not start it again", async () => {
  audio.load(a, 0);
  audio.play();
  audio.setNext(b);
  state({ position: 199 });
  events = [];
  tell({ type: "ended", next: b.id });
  expect(events[0]).toBe("ended");
  expect(audio.track).toBe(b);
  expect(audio.load(b, 0)).toBe(false);
  expect(await commands("load")).toHaveLength(1);
});

test("the last song ends paused at its end", () => {
  audio.load(a, 0);
  audio.play();
  state({ position: 199 });
  events = [];
  tell({ type: "ended", next: null });
  expect(events).toEqual(["pause", "ended"]);
  expect(audio.currentTime).toBe(200);
});

test("a song that can't play is an error, and playing again clears it", () => {
  audio.load(a, 0);
  audio.play();
  events = [];
  state({ playing: false, failed: true });
  expect(events).toEqual(["error"]);
  expect(audio.error).not.toBeNull();
  audio.play();
  expect(audio.error).toBeNull();
});

test("the lock screen skips songs, and stopping reaches an app that moved on", async () => {
  tell({ type: "skip", back: true });
  expect(skipped).toHaveBeenCalledWith(true);
  await commands("pause");
  sent = [];
  audio.stop();
  expect(await commands("pause")).toHaveLength(1);
});

test("what karaoke makes of the song goes to the app, until another song plays", async () => {
  audio.load(a, 0);
  audio.play();
  state({ position: 5 });
  const live = { track: a, player: {} as { onmessage?: (event: object) => void }, follow: vi.fn() };
  Object.assign(karaoke, { live, state: { on: a.id, singer: 0 } });
  karaoke.changed();
  karaoke.changed();
  expect(await commands("karaoke")).toEqual([{ type: "karaoke", id: a.id, on: true, singer: 0 }]);
  state({ position: 6 });
  expect(live.follow).toHaveBeenLastCalledWith({ seconds: expect.closeTo(6), playing: true });

  const left = new Int16Array([1, -2]);
  const right = new Int16Array([3, 4]);
  const make = (data: object) => live.player.onmessage?.({ data });
  make({ type: "tape", tape: { from: 7, song: [left, right] }, shift: -9 });
  make({ type: "music", from: 8, left: right, right: left });
  await vi.advanceTimersByTimeAsync(0);
  expect(sounds.map((s) => s.headers)).toEqual([
    { song: a.id, kind: "tape", from: "7", shift: "-9" },
    { song: a.id, kind: "music", from: "8", shift: "0" },
  ]);
  expect([...(sounds[0]?.body ?? [])]).toEqual([1, 0, 254, 255, 3, 0, 4, 0]);

  karaoke.state = { on: a.id, singer: 0.5 };
  karaoke.changed();
  audio.load(b, 0);
  make({ type: "music", from: 9, left, right });
  expect((await commands("karaoke")).slice(1)).toEqual([
    { type: "karaoke", id: a.id, on: true, singer: 0.5 },
    { type: "karaoke", id: null, on: false, singer: 0.5 },
  ]);
  expect(sounds).toHaveLength(2);
});
