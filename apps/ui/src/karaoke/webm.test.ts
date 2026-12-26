import { expect, test } from "bun:test";
import { webmIndex } from "./webm";

/** An element: its id, its size in two bytes, and what is in it. */
function element(id: number[], ...inside: (number[] | Uint8Array)[]): Uint8Array {
  const data = inside.flatMap((part) => [...part]);
  return Uint8Array.from([...id, 0x40 | (data.length >> 8), data.length & 0xff, ...data]);
}
const HEADER = element([0x1a, 0x45, 0xdf, 0xa3], [0x42, 0x86, 0x81, 1]);
const INFO = element([0x15, 0x49, 0xa9, 0x66], element([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40]));
const TRACKS = element([0x16, 0x54, 0xae, 0x6b], [0xae, 0x80]);
const cue = (ms: number, position: number) =>
  element(
    [0xbb],
    element([0xb3], [ms >> 8, ms & 0xff]),
    element([0xb7], element([0xf1], [position >> 8, position & 0xff])),
  );

/** A mock file whose index has clusters at 0 s, 10 s and 20 s. */
function mockFile(parts: (cues: Uint8Array) => Uint8Array[]): Uint8Array {
  const cuesAt = (first: number) =>
    element(
      [0x1c, 0x53, 0xbb, 0x6b],
      cue(0, first),
      cue(10_001, first + 500),
      cue(20_001, first + 900),
    );
  const before = INFO.length + TRACKS.length + cuesAt(0).length;
  const body = parts(cuesAt(before));
  // A segment of unknown size, as a file made while it was sent has.
  const segment = [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  return Uint8Array.from([...HEADER, ...segment, ...body.flatMap((b) => [...b])]);
}
const CLUSTER = element([0x1f, 0x43, 0xb6, 0x75], [0xe7, 0x81, 0]);

test("reads where each cluster starts", () => {
  const file = mockFile((cues) => [INFO, TRACKS, cues, CLUSTER]);
  const first = file.length - CLUSTER.length;
  expect(webmIndex(file)).toEqual({
    head: first,
    clusters: [
      { ms: 0, byte: first },
      { ms: 10_001, byte: first + 500 },
      { ms: 20_001, byte: first + 900 },
    ],
  });
});

test("gives nothing for a file cut before the index ends, or with none before the music", () => {
  const file = mockFile((cues) => [INFO, TRACKS, cues]);
  expect(webmIndex(file)).not.toBeNull();
  expect(webmIndex(file.subarray(0, file.length - 1))).toBeNull();
  const late = mockFile((cues) => [INFO, TRACKS, CLUSTER, cues]);
  expect(webmIndex(late.subarray(0, late.length - 60))).toBeNull();
});

test("gives nothing for what isn't WebM", () => {
  expect(webmIndex(new Uint8Array(0))).toBeNull();
  expect(webmIndex(new TextEncoder().encode("ID3 mock song, not a WebM file"))).toBeNull();
  expect(webmIndex(new Uint8Array(200))).toBeNull();
});
