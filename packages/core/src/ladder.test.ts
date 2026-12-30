import { describe, expect, test } from "vitest";
import {
  lengthMatches,
  mergeDuplicates,
  otherUploads,
  songKey,
  swapQuery,
  versionWords,
} from "./ladder";
import type { Track, VideoId } from "./types";

let next = 0;
const track = (extra: Partial<Track> = {}): Track => ({
  id: `mock_${String(next++).padStart(6, "0")}` as VideoId,
  title: "Mock Song",
  artists: [{ id: "UCmock", name: "Mock Artist" }],
  durationMs: 200_000,
  artworkUrl: "",
  kind: "official-audio",
  ...extra,
});
const video = (extra: Partial<Track> = {}) => track({ kind: "music-video", ...extra });

describe("lengthMatches", () => {
  test("allows up to 3 s either way", () => {
    expect(lengthMatches(200_000, 203_000)).toBe(true);
    expect(lengthMatches(203_000, 200_000)).toBe(true);
    expect(lengthMatches(200_000, 200_000)).toBe(true);
    expect(lengthMatches(200_000, 203_001)).toBe(false);
    expect(lengthMatches(196_999, 200_000)).toBe(false);
  });

  test("an unknown length never matches", () => {
    expect(lengthMatches(0, 0)).toBe(false);
    expect(lengthMatches(0, 2_000)).toBe(false);
    expect(lengthMatches(200_000, 0)).toBe(false);
  });
});

describe("versionWords", () => {
  test("finds each word of an altered version or another recording, whatever the case", () => {
    expect(versionWords("Mock Song (Sped-Up)")).toEqual(["sped up"]);
    expect(versionWords("MOCK SONG [SLOWED + REVERB]")).toEqual(["slowed", "reverb"]);
    expect(versionWords("Mock Song - Nightcore")).toEqual(["nightcore"]);
    expect(versionWords("Mock Song 8D Audio")).toEqual(["8d"]);
    expect(versionWords("Mock Song (Acoustic Cover)")).toEqual(["cover", "acoustic"]);
    expect(versionWords("Mock Song (Live at Mock Hall / 2001)")).toEqual(["live"]);
    expect(versionWords("Mock Song - Mock DJ Remix")).toEqual(["remix"]);
    expect(versionWords("Mock Song (Demo) [Unplugged]")).toEqual(["demo", "unplugged"]);
    expect(versionWords("Mock Song (Alternate Version)")).toEqual(["alternate"]);
    expect(versionWords("Mock Song | Karaoke Version")).toEqual(["karaoke"]);
    expect(versionWords("Mock Song (Instrumental)")).toEqual(["instrumental"]);
  });

  test("matches whole words only", () => {
    expect(versionWords("Discovery")).toEqual([]);
    expect(versionWords("Recovered Reverberation")).toEqual([]);
    expect(versionWords("Alive and Delivered")).toEqual([]);
    expect(versionWords("Mock Song")).toEqual([]);
  });
});

describe("mergeDuplicates", () => {
  test("keeps the first upload of each song in order", () => {
    const a = track({ title: "Mock Song!" });
    const sameSong = video({ title: "mock song", artists: [{ id: "", name: "MOCK ARTIST" }] });
    const other = track({ title: "Other Mock Song" });
    const sameId = { ...other, title: "Renamed" };
    const { kept, merged } = mergeDuplicates([a, other, sameSong, sameId], (t) => t);
    expect(kept).toEqual([a, other]);
    expect(merged).toBe(2);
  });

  test("the same title by another artist is another song", () => {
    const a = track();
    const b = track({ artists: [{ id: "", name: "Other Mock Artist" }] });
    expect(mergeDuplicates([a, b], (t) => t).kept).toEqual([a, b]);
  });

  test("uploads with no title merge only on their video id", () => {
    const a = track({ title: "" });
    const b = track({ title: "" });
    expect(mergeDuplicates([a, b, a], (t) => t)).toEqual({ kept: [a, b], merged: 1 });
  });

  test("works on any item that holds a song", () => {
    const a = { song: track() };
    const b = { song: { ...a.song } };
    expect(mergeDuplicates([a, b], (i) => i.song).kept).toEqual([a]);
  });

  test("songKey ignores case and punctuation", () => {
    expect(songKey(track({ title: "Don't Stop, Mock!" }))).toBe(
      songKey(track({ title: "dont stop mock", artists: [{ id: "", name: "mock-artist" }] })),
    );
  });
});

describe("swapQuery", () => {
  test("searches for the artist and the title without its brackets", () => {
    expect(swapQuery(video({ title: "Mock Song (Official Music Video)" }))).toBe(
      "Mock Artist Mock Song",
    );
    expect(swapQuery(video({ title: "Mock Song [4K] | Mock Label" }))).toBe(
      "Mock Artist Mock Song",
    );
  });

  test("does not repeat an artist the title already names", () => {
    expect(swapQuery(video({ title: "Mock Artist - Mock Song [Official Video]" }))).toBe(
      "Mock Artist - Mock Song",
    );
  });

  test("drops what YouTube adds to channel names", () => {
    const vevo = video({ artists: [{ id: "", name: "MockArtistVEVO" }] });
    const topic = video({ artists: [{ id: "", name: "Mock Artist - Topic" }] });
    expect(swapQuery(vevo)).toBe("MockArtist Mock Song");
    expect(swapQuery(topic)).toBe("Mock Artist Mock Song");
  });

  test("keeps a title that is all brackets, and works with no artist", () => {
    expect(swapQuery(video({ title: "[Mock Song]" }))).toBe("Mock Artist [Mock Song]");
    expect(swapQuery(video({ artists: [] }))).toBe("Mock Song");
  });
});

describe("otherUploads", () => {
  test("official audio finds its video, even beside another audio with the same title", () => {
    const [audio, again, clip] = [track(), track(), video()];
    expect(otherUploads(audio, [audio, again, clip])).toEqual([again, clip]);
    expect(otherUploads(clip, [audio, clip])).toEqual([audio]);
  });

  test("a video's title may name the artist and say more", () => {
    const audio = track();
    const videos = [
      video({ title: "Mock Artist - Mock Song (Official Video)" }),
      video({ title: "Mock Artist【Mock Song】Official MV" }),
    ];
    expect(otherUploads(audio, videos)).toEqual(videos);
    for (const v of videos) expect(otherUploads(v, [audio])).toEqual([audio]);
  });

  test("knows an artist by their page when the name is in another language", () => {
    const audio = track({ artists: [{ id: "UCmock", name: "模擬歌手" }] });
    const clip = video({ title: "Mock Song - Another Name" });
    expect(otherUploads(audio, [clip])).toEqual([clip]);
    expect(otherUploads(clip, [audio])).toEqual([audio]);
  });

  test("leaves out the artist's other songs, and other people's uploads", () => {
    const other = video({ title: "Mock Artist - Other Tune" });
    const fan = video({ artists: [{ id: "", name: "Somebody" }] });
    expect(otherUploads(track(), [other, fan])).toEqual([]);
    expect(otherUploads(video({ title: "Mock Artist - Mock Song" }), [other, fan])).toEqual([]);
  });
});
