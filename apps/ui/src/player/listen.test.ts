import type { Track, TrackId } from "@looptone/core";
import { expect, test } from "vitest";
import {
  finished,
  heard,
  type Listen,
  newListenId,
  seeked,
  startListen,
  toReport,
  withLength,
} from "./listen";

const song: Track = {
  id: "aaaaaaaaaaa" as TrackId,
  title: "Mock Song",
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: 200_000,
  artworkUrl: "",
  kind: "official-audio",
};

const play = (listen: Listen, ...positions: number[]) => positions.reduce(heard, listen);
const fresh = (fromMs = 0) => startListen("listen-1", song, 1_000, fromMs);

test("listening counts the time the playhead moves forward", () => {
  const listen = play(fresh(), 0, 250, 500, 1_000);
  expect(toReport(listen)).toEqual({
    track: song,
    playedAt: 1_000,
    msListened: 1_000,
    positionMs: 1_000,
    ended: false,
  });
});

test("a seek moves the position without counting the jump", () => {
  const listen = play(seeked(play(fresh(), 0, 1_000), 90_000), 90_000, 90_500);
  expect(toReport(listen)).toMatchObject({ msListened: 1_500, positionMs: 90_500 });
});

test("a large step with no seek event is a jump, not listening", () => {
  expect(toReport(play(fresh(), 0, 1_000, 60_000))?.msListened).toBe(1_000);
});

test("a song that never played is not reported", () => {
  expect(toReport(fresh(42_000))).toBeNull();
  expect(toReport(play(fresh(), 0))).toBeNull();
});

test("a song that ended is reported as ended at its full length", () => {
  const listen = finished(play(fresh(), 0, 500), 200_000);
  expect(toReport(listen)).toMatchObject({ ended: true, positionMs: 200_000, msListened: 500 });
});

test("a song that came without its length is reported with the length of its audio", () => {
  const unknown = startListen("listen-1", { ...song, durationMs: 0 }, 1_000, 0);
  const length = (l: Listen) => toReport(play(l, 0, 500))?.track.durationMs;
  expect(length(withLength(unknown, 255_201.4))).toBe(255_201);
  expect(length(withLength(unknown, 0))).toBe(0);
  expect(length(withLength(fresh(), 199_000))).toBe(200_000);
});

test("listen ids are different every time and fit what the server accepts", () => {
  const a = newListenId();
  expect(a).toMatch(/^[a-f0-9]{24}$/);
  expect(newListenId()).not.toBe(a);
});
