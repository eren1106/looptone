import { expect, test } from "bun:test";
import type { Download, DownloadStatus, LocalId, Track, TrackId, VideoId } from "@looptone/core";
import * as fc from "fast-check";
import { anyActive, listDownload, queueLocally } from "./downloadState";

const song = (n: number): Track => ({
  id: `video_${String(n).padStart(5, "0")}` as VideoId,
  title: `Mock Song ${n}`,
  artists: [],
  durationMs: 1000,
  artworkUrl: "",
  kind: "official-audio",
});
const local: Track = { ...song(9), id: "local:0123456789abcdef" as LocalId, kind: "local-file" };
const entry = (n: number, status: DownloadStatus): Download => ({
  track: song(n),
  requestedAt: n,
  status,
});

test("polling runs only while a download waits or runs", () => {
  expect(anyActive([entry(1, { state: "done", bytes: 1, savedAt: 1 })])).toBe(false);
  expect(anyActive([entry(1, { state: "failed", reason: "x" })])).toBe(false);
  expect(anyActive([entry(1, { state: "queued" })])).toBe(true);
  expect(anyActive([entry(1, { state: "downloading", percent: 5 })])).toBe(true);
  expect(anyActive([])).toBe(false);
});

test("queueing locally adds new songs first, retries failed ones, and skips local files", () => {
  const list = [
    entry(1, { state: "done", bytes: 1, savedAt: 1 }),
    entry(2, { state: "failed", reason: "x" }),
    entry(3, { state: "downloading", percent: 50 }),
  ];
  const next = queueLocally(list, [song(4), song(5), song(1), song(2), song(3), local], 99);
  expect(next.map((d) => [d.track.id, d.status.state])).toEqual([
    [song(2).id, "queued"],
    [song(5).id, "queued"],
    [song(4).id, "queued"],
    [song(1).id, "done"],
    [song(3).id, "downloading"],
  ]);
});

test("a playlist's download state counts YouTube songs and lists what is missing", () => {
  const states = new Map<TrackId, DownloadStatus>([
    [song(1).id, { state: "done", bytes: 1, savedAt: 1 }],
    [song(2).id, { state: "failed", reason: "x" }],
  ]);
  const of = (id: TrackId) => states.get(id) ?? null;
  expect(listDownload([song(1), song(2), song(3), local], of)).toEqual({
    state: "partial",
    done: 1,
    total: 3,
    active: 0,
    missing: [song(2), song(3)],
  });
  expect(listDownload([song(1), local], of)).toMatchObject({ state: "done", done: 1, total: 1 });
  expect(listDownload([song(3)], of)).toMatchObject({ state: "none", missing: [song(3)] });
  states.set(song(3).id, { state: "queued" });
  expect(listDownload([song(1), song(3)], of)).toMatchObject({ state: "active", active: 1 });
  expect(listDownload([local], of)).toMatchObject({ state: "done", total: 0 });
});

test("the counts add up, whatever each song is doing", () => {
  const status = fc.constantFrom<DownloadStatus | null | "local">(
    { state: "done", bytes: 1, savedAt: 1 },
    { state: "failed", reason: "x" },
    { state: "queued" },
    { state: "downloading", percent: 5 },
    null,
    "local",
  );
  fc.assert(
    fc.property(fc.array(status, { maxLength: 12 }), (statuses) => {
      const tracks = statuses.map((s, n) => (s === "local" ? local : song(n)));
      const list = listDownload(tracks, (id) => {
        const s = statuses[tracks.findIndex((t) => t.id === id)];
        return s === "local" || !s ? null : s;
      });
      expect(list.done + list.active + list.missing.length).toBe(list.total);
      expect(list.total).toBe(statuses.filter((s) => s !== "local").length);
      // "Downloading" says how many are on their way, and shows only while some are.
      expect(list.state === "active").toBe(list.active > 0);
      expect(list.state === "done").toBe(list.done === list.total);
      expect(list.state === "partial").toBe(
        list.active === 0 && list.done > 0 && list.done < list.total,
      );
    }),
  );
});
