import type { Track, TrackId } from "@looptone/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type IosCommand, type IosEvent, type IosMessage, IosOutput } from "./iosOutput";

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
  events = [];
  audio = new IosOutput(1, 0, async (message) => sent.push(message));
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
