import { describe, expect, test } from "bun:test";
import { currentLine, lyricsFrom, parseLrc } from "./lyrics";

describe("parseLrc", () => {
  test("reads minutes, seconds and hundredths or thousandths", () => {
    expect(parseLrc("[00:01.5]one\n[01:02.30]two\n[02:03.456] three ")).toEqual([
      { ms: 1500, text: "one" },
      { ms: 62300, text: "two" },
      { ms: 123456, text: "three" },
    ]);
  });

  test("leaves out tags without a time and lines without a tag", () => {
    expect(parseLrc("[ar:Mock Artist]\n[length:03:20]\nno tag\n[00:05]hi")).toEqual([
      { ms: 5000, text: "hi" },
    ]);
  });

  test("repeats a line with several time tags, in time order", () => {
    expect(parseLrc("[00:10.00][00:30.00]chorus\n[00:20.00]verse")).toEqual([
      { ms: 10000, text: "chorus" },
      { ms: 20000, text: "verse" },
      { ms: 30000, text: "chorus" },
    ]);
  });

  test("keeps an empty timed line, which marks a break", () => {
    expect(parseLrc("[00:01.00]a\r\n[00:04.00]\r\n")).toEqual([
      { ms: 1000, text: "a" },
      { ms: 4000, text: "" },
    ]);
  });

  test("keeps brackets inside the words", () => {
    expect(parseLrc("[00:01.00]a [softly] b")).toEqual([{ ms: 1000, text: "a [softly] b" }]);
  });

  test("applies an offset", () => {
    expect(parseLrc("[offset:+500]\n[00:02.00]a")).toEqual([{ ms: 1500, text: "a" }]);
  });
});

describe("currentLine", () => {
  const lines = parseLrc("[00:01.00]a\n[00:03.00]b\n[00:05.00]c");
  test("is -1 before the first line", () => expect(currentLine(lines, 999)).toBe(-1));
  test("is the last line that started", () => {
    expect(currentLine(lines, 1000)).toBe(0);
    expect(currentLine(lines, 4999)).toBe(1);
    expect(currentLine(lines, 60000)).toBe(2);
  });
  test("is -1 with no lines", () => expect(currentLine([], 5000)).toBe(-1));
});

describe("lyricsFrom", () => {
  const none = { instrumental: false, plainLyrics: null, syncedLyrics: null };
  test("prefers synced lyrics", () => {
    expect(lyricsFrom({ ...none, plainLyrics: "a", syncedLyrics: "[00:01.00]a" }).kind).toBe(
      "synced",
    );
  });
  test("falls back to plain text, line by line", () => {
    expect(lyricsFrom({ ...none, plainLyrics: "a\n\nb\n", syncedLyrics: "" })).toEqual({
      kind: "plain",
      lines: ["a", "", "b"],
    });
  });
  test("tells instrumental from not found", () => {
    expect(lyricsFrom({ ...none, instrumental: true })).toEqual({ kind: "instrumental" });
    expect(lyricsFrom(none)).toEqual({ kind: "none" });
  });
});
