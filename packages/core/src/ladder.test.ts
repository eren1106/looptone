import { describe, expect, test } from "bun:test";
import {
  lengthMatches,
  mergeDuplicates,
  pickOfficialAudio,
  songKey,
  swapQuery,
  versionWords,
} from "./ladder";
import type { Track, VideoId } from "./types";

let next = 0;
const track = (extra: Partial<Track> = {}): Track => ({
  videoId: `mock_${String(next++).padStart(6, "0")}` as VideoId,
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

describe("pickOfficialAudio", () => {
  const entry = video({ title: "Mock Song (feat. Guest Mock)", durationMs: 200_000 });

  test("picks the first official audio of the same song within 3 s", () => {
    const match = track({ title: "Mock Song (feat. Guest Mock)", durationMs: 202_500 });
    const later = track({ title: "Mock Song", durationMs: 200_000 });
    expect(pickOfficialAudio(entry, [match, later])).toBe(match);
  });

  test("keeps an entry that is already official audio", () => {
    expect(pickOfficialAudio(track(), [track()])).toBeNull();
  });

  test("skips a candidate whose length is off by more than 3 s", () => {
    const long = track({ durationMs: 203_001 });
    const right = track({ durationMs: 197_000 });
    expect(pickOfficialAudio(entry, [long, right])).toBe(right);
    expect(pickOfficialAudio(entry, [long])).toBeNull();
  });

  test("skips videos, and the entry itself", () => {
    expect(pickOfficialAudio(entry, [video(), { ...entry, kind: "official-audio" }])).toBeNull();
  });

  test("skips an altered version unless the entry is one too", () => {
    const spedUp = track({ title: "Mock Song (Sped Up)" });
    expect(pickOfficialAudio(entry, [spedUp])).toBeNull();
    const slowedEntry = video({ title: "Mock Song (Slowed)" });
    const slowed = track({ title: "Mock Song (Slowed)" });
    expect(pickOfficialAudio(slowedEntry, [slowed])).toBe(slowed);
  });

  test("never swaps one recording for another", () => {
    const live = video({ title: "Mock Song (Live at Mock Hall / 2001)" });
    const otherLive = track({ title: "Mock Song (Live in Mock City / 1995)" });
    const studio = track({ title: "Mock Song" });
    const sameLive = track({ title: "Mock Song (Live at Mock Hall / 2001)" });
    expect(pickOfficialAudio(live, [otherLive, studio])).toBeNull();
    expect(pickOfficialAudio(live, [otherLive, sameLive])).toBe(sameLive);
    expect(pickOfficialAudio(video({ title: "Mock Song" }), [otherLive])).toBeNull();
    expect(pickOfficialAudio(video({ title: "Mock Song (Slowed)" }), [studio])).toBeNull();
  });

  test("skips another song by the same artist", () => {
    expect(pickOfficialAudio(entry, [track({ title: "Other Mock Song" })])).toBeNull();
    const plain = video({ title: "Mock Song" });
    expect(pickOfficialAudio(plain, [track({ title: "Mock Song Pt. 2" })])).toBeNull();
    expect(pickOfficialAudio(video({ title: "Mock Songbird" }), [track()])).toBeNull();
  });

  test("skips the same title by another artist", () => {
    const other = track({ artists: [{ id: "", name: "Other Mock Artist" }] });
    expect(pickOfficialAudio(video({ title: "Mock Song" }), [other])).toBeNull();
  });

  test("matches through what YouTube adds to titles and channel names", () => {
    const messy = video({
      title: "Mock Artist - Mock Song ft. Guest Mock [Official Video] Mock Soundtrack",
      artists: [{ id: "", name: "MockArtistVEVO" }],
    });
    const audio = track({ title: "Mock Song (feat. Guest Mock)" });
    expect(pickOfficialAudio(messy, [audio])).toBe(audio);
    const remaster = track({ title: "Mock Song - Remastered 2011" });
    expect(pickOfficialAudio(video({ title: "Mock Song" }), [remaster])).toBe(remaster);
  });

  test("never swaps an entry of unknown length", () => {
    expect(pickOfficialAudio(video({ durationMs: 0 }), [track({ durationMs: 0 })])).toBeNull();
  });
});
