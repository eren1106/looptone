import { describe, expect, test } from "bun:test";
import { isLinkProblem, LINK_PROBLEMS, parseListId, parseYoutubeLink, problemText } from "./link";
import type { VideoId } from "./types";

const LIST = "PLmockPlaylist0123456789abcdefABCD";
const VIDEO = "jNQXAC9IVRw" as VideoId;

describe("parseYoutubeLink", () => {
  test("plain text stays a search", () => {
    for (const text of ["", "   ", "mock song", "mock", "youtube", "music"]) {
      expect(parseYoutubeLink(text)).toBeNull();
    }
  });

  test("links to other sites stay a search, look-alike hosts included", () => {
    for (const text of [
      `https://example.test/playlist?list=${LIST}`,
      `https://youtube.com.example.test/playlist?list=${LIST}`,
      `https://notyoutube.com/watch?v=${VIDEO}`,
      `https://www.youtube.com/watch?v=${VIDEO} and more words`,
    ]) {
      expect(parseYoutubeLink(text)).toBeNull();
    }
  });

  test("a playlist link on every YouTube host is a playlist", () => {
    for (const text of [
      `https://www.youtube.com/playlist?list=${LIST}`,
      `https://youtube.com/playlist?list=${LIST}`,
      `https://m.youtube.com/playlist?list=${LIST}`,
      `https://music.youtube.com/playlist?list=${LIST}`,
      `http://music.youtube.com/playlist?list=${LIST}&si=share123`,
      `music.youtube.com/playlist?list=${LIST}`,
      `  https://www.youtube.com/playlist?list=${LIST}  `,
      `HTTPS://WWW.YOUTUBE.COM/playlist?list=${LIST}`,
    ]) {
      expect(parseYoutubeLink(text)).toEqual({ kind: "playlist", listId: LIST });
    }
  });

  test("a song link that also names a playlist imports the playlist", () => {
    for (const text of [
      `https://www.youtube.com/watch?v=${VIDEO}&list=${LIST}&index=3`,
      `https://music.youtube.com/watch?v=${VIDEO}&list=${LIST}`,
      `https://youtu.be/${VIDEO}?list=${LIST}`,
    ]) {
      expect(parseYoutubeLink(text)).toEqual({ kind: "playlist", listId: LIST });
    }
  });

  test("a song link on every YouTube host is that song", () => {
    for (const text of [
      `https://www.youtube.com/watch?v=${VIDEO}`,
      `https://m.youtube.com/watch?v=${VIDEO}&t=42s`,
      `https://music.youtube.com/watch?v=${VIDEO}&feature=share`,
      `https://youtu.be/${VIDEO}`,
      `youtu.be/${VIDEO}?si=share123`,
      `https://www.youtube.com/shorts/${VIDEO}`,
      `https://www.youtube.com/embed/${VIDEO}`,
    ]) {
      expect(parseYoutubeLink(text)).toEqual({ kind: "song", videoId: VIDEO });
    }
  });

  test("automatic mixes are refused, curated playlists are not", () => {
    for (const mix of ["RDMM", `RD${VIDEO}`, "RDAMVMmock", "RDEMmockArtist", "RDTMAK5uy_mock"]) {
      expect(parseYoutubeLink(`https://www.youtube.com/playlist?list=${mix}`)).toEqual({
        kind: "refused",
        reason: "mix",
      });
    }
    const curated = "RDCLAK5uy_mockCuratedPlaylist012345678";
    expect(parseYoutubeLink(`https://music.youtube.com/playlist?list=${curated}`)).toEqual({
      kind: "playlist",
      listId: curated,
    });
  });

  test("the liked lists are refused", () => {
    for (const liked of ["LL", "LM"]) {
      expect(parseYoutubeLink(`https://music.youtube.com/playlist?list=${liked}`)).toEqual({
        kind: "refused",
        reason: "liked",
      });
    }
  });

  test("a song played from a mix or a liked list shows the song and says why the list is left out", () => {
    expect(parseYoutubeLink(`https://www.youtube.com/watch?v=${VIDEO}&list=RD${VIDEO}`)).toEqual({
      kind: "song",
      videoId: VIDEO,
      refused: "mix",
    });
    expect(parseYoutubeLink(`https://music.youtube.com/watch?v=${VIDEO}&list=LM`)).toEqual({
      kind: "song",
      videoId: VIDEO,
      refused: "liked",
    });
  });

  test("a YouTube link with neither a song nor a playlist is refused", () => {
    for (const text of [
      "https://www.youtube.com/",
      "https://www.youtube.com/@mockartist",
      "https://www.youtube.com/results?search_query=mock",
      "https://www.youtube.com/watch?v=short",
      "https://www.youtube.com/playlist?list=bad*id",
      "https://youtu.be/",
    ]) {
      expect(parseYoutubeLink(text)).toEqual({ kind: "refused", reason: "other-link" });
    }
  });
});

test("every problem reads as one line: why, then what to do", () => {
  for (const [problem, { why, fix }] of Object.entries(LINK_PROBLEMS)) {
    expect(why).toMatch(/\.$/);
    expect(fix).toMatch(/\.$/);
    expect(problemText(problem as keyof typeof LINK_PROBLEMS)).toBe(`${why} ${fix}`);
  }
  expect(problemText("private")).toBe(
    "This playlist is private. Make it unlisted on YouTube, then paste the link again.",
  );
});

test("parseListId accepts a readable playlist id and nothing else", () => {
  expect(parseListId(LIST)).toBe(LIST);
  expect(parseListId("RDCLAK5uy_mockCuratedPlaylist")).toBe("RDCLAK5uy_mockCuratedPlaylist");
  for (const bad of ["", "P", "PL mock", "PL/mock", "RDMM", "LL", "LM", "x".repeat(129)]) {
    expect(parseListId(bad)).toBeNull();
  }
});

test("isLinkProblem knows every problem and nothing else", () => {
  for (const problem of Object.keys(LINK_PROBLEMS)) expect(isLinkProblem(problem)).toBe(true);
  for (const other of ["", "toString", "constructor", 42, null, undefined]) {
    expect(isLinkProblem(other)).toBe(false);
  }
});
