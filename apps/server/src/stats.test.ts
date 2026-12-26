import { describe, expect, test } from "bun:test";
import type { ArtistSummary, DayStats, Stats, Track, VideoId } from "@looptone/core";
import { openDatabase } from "./db";
import { createLibrary } from "./library";
import { createStats, statsRoutes } from "./stats";

const song = (n: number): Track => ({
  id: `video_${String(n).padStart(5, "0")}` as VideoId,
  title: `Mock Song ${n}`,
  artists: [{ id: `UC${n}`, name: `Mock Artist ${n}` }],
  album: { id: `MPRE${n}`, name: `Mock Album ${n}` },
  durationMs: 180_000,
  artworkUrl: `https://example.test/${n}.jpg`,
  kind: "official-audio",
});

/** Local times, so the test passes in any time zone. */
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const NOW = at(2026, 3, 10, 20);

function setup(picked: ArtistSummary[] = []) {
  const db = openDatabase(":memory:");
  const library = createLibrary(db, () => NOW);
  let n = 0;
  const play = (track: Track, playedAt: number, msListened = 120_000, ended = false) =>
    library.recordPlay(`play_${n++}`, { track, playedAt, msListened, positionMs: 0, ended });
  const stats = createStats({ db, library, picked: () => picked, now: () => NOW });
  const app = statsRoutes(stats);
  const get = async (range: string) =>
    (await app.request(`/stats/${range}`)).json() as Promise<Stats>;
  return { library, play, get, app };
}

describe("stats", () => {
  test("totals cover only the range, and a skip is not a play", async () => {
    const { play, get } = setup();
    play(song(1), at(2026, 3, 9));
    play(song(1), at(2026, 3, 8));
    play(song(2), at(2026, 3, 8), 5_000); // skipped
    play(song(3), at(2025, 12, 1));

    const week = await get("week");
    expect(week.plays).toBe(2);
    expect(week.songs).toBe(1);
    expect(week.minutes).toBe(4);
    expect(week.topSongs.map((s) => [s.track.title, s.plays])).toEqual([["Mock Song 1", 2]]);

    const year2025 = await get("2025");
    expect(year2025.plays).toBe(1);
    expect(year2025.years).toEqual([2026, 2025]);
    expect((await get("all")).plays).toBe(3);
  });

  test("new songs are those first played in the range", async () => {
    const { play, get } = setup();
    play(song(1), at(2025, 6, 1));
    play(song(1), at(2026, 3, 9));
    play(song(2), at(2026, 3, 9));
    expect((await get("week")).newSongs).toBe(1);
  });

  test("minutes by hour and by day, for the heatmap", async () => {
    const { play, get } = setup();
    play(song(1), at(2026, 3, 9, 21), 600_000);
    play(song(2), at(2026, 3, 9, 21), 300_000);
    play(song(3), at(2026, 3, 1, 8), 60_000);
    const stats = await get("month");
    expect(stats.byHour[21]).toBe(15);
    expect(stats.byHour[8]).toBe(1);
    expect(stats.calendar.end).toBe("2026-03-10");
    expect(stats.calendar.start).toBe("2025-03-11");
    expect(stats.calendar.minutes).toEqual({ "2026-03-09": 15, "2026-03-01": 1 });

    const year = await get("2026");
    expect([year.calendar.start, year.calendar.end]).toEqual(["2026-01-01", "2026-12-31"]);
  });

  test("the streak runs to today across ranges", async () => {
    const { play, get } = setup();
    for (const day of [6, 7, 8, 9, 10]) play(song(1), at(2026, 3, day, 9));
    play(song(1), at(2026, 2, 1));
    play(song(1), at(2026, 2, 2));
    expect((await get("2025")).streak).toEqual({ current: 5, best: 5 });
  });

  test("forgotten favourites: liked, played before, untouched for 90 days", async () => {
    const { library, play, get } = setup();
    const old = at(2025, 10, 1);
    library.like(song(1), old);
    library.like(song(2), old);
    library.like(song(3), at(2026, 3, 1)); // liked lately: not forgotten yet
    play(song(1), old);
    play(song(1), old + 1000);
    play(song(2), at(2026, 3, 5)); // played lately
    const stats = await get("month");
    expect(stats.forgotten.map((s) => [s.track.title, s.plays])).toEqual([["Mock Song 1", 2]]);
  });

  test("on repeat: the most played of the last 30 days", async () => {
    const { play, get } = setup();
    play(song(1), at(2026, 3, 1));
    play(song(2), at(2026, 3, 2));
    play(song(2), at(2026, 3, 3));
    play(song(3), at(2025, 1, 1));
    expect((await get("2025")).onRepeat.map((s) => s.track.title)).toEqual([
      "Mock Song 2",
      "Mock Song 1",
    ]);
  });

  test("a bad range is refused", async () => {
    const { app } = setup();
    expect((await app.request("/stats/yesterday")).status).toBe(400);
  });

  test("each hour's most played song", async () => {
    const { play, get } = setup();
    play(song(1), at(2026, 3, 9, 21));
    play(song(2), at(2026, 3, 8, 21));
    play(song(2), at(2026, 3, 7, 21));
    play(song(3), at(2026, 3, 7, 21), 5_000); // skipped
    const { topByHour } = await get("month");
    expect(topByHour).toHaveLength(24);
    expect([topByHour[21]?.track.title, topByHour[21]?.plays]).toEqual(["Mock Song 2", 2]);
    expect(topByHour[8]).toBeNull();
  });

  test("one day: its songs, the most played first", async () => {
    const { play, app } = setup();
    play(song(1), at(2026, 3, 9, 8));
    play(song(2), at(2026, 3, 9, 21), 300_000);
    play(song(2), at(2026, 3, 9, 23), 300_000);
    play(song(3), at(2026, 3, 10, 0)); // the next day
    const day = (await (await app.request("/stats/day/2026-03-09")).json()) as DayStats;
    expect(day.songs.map((s) => [s.track.title, s.plays])).toEqual([
      ["Mock Song 2", 2],
      ["Mock Song 1", 1],
    ]);
    expect([day.plays, day.minutes]).toEqual([3, 12]);
    expect((await app.request("/stats/day/2026-02-30")).status).toBe(400);
  });

  test("an artist spelled in capitals on one upload is one artist", async () => {
    const { play, get } = setup();
    const by = (n: number, name: string) => ({ ...song(n), artists: [{ id: "", name }] });
    play(by(1, "MÖCK ARTIST"), at(2026, 3, 9));
    play(by(2, "Möck Artist"), at(2026, 3, 8));
    play(by(2, "Möck Artist"), at(2026, 3, 7));
    const { artists, topArtists } = await get("week");
    expect(artists).toBe(1);
    expect(topArtists.map((a) => [a.name, a.plays])).toEqual([["Möck Artist", 3]]);
  });

  test("favourite artists: the most played, then the picks", async () => {
    const pick = (n: number): ArtistSummary => ({
      id: `UC${n}`,
      name: `Mock Artist ${n}`,
      artworkUrl: `https://example.test/artist-${n}.jpg`,
    });
    const { play, app } = setup([pick(9), pick(2)]);
    play(song(1), at(2026, 3, 9));
    play(song(2), at(2026, 3, 8));
    play(song(2), at(2026, 3, 7));
    const artists = (await (await app.request("/favourite-artists")).json()) as ArtistSummary[];
    expect(artists.map((a) => a.name)).toEqual(["Mock Artist 2", "Mock Artist 1", "Mock Artist 9"]);
    // A picked artist keeps their own photo, not a song cover.
    expect(artists[0]?.artworkUrl).toBe("https://example.test/artist-2.jpg");
  });
});
