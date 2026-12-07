import { describe, expect, test } from "bun:test";
import { parseDay, parseStatsRange, streaks } from "./stats";

describe("parseStatsRange", () => {
  test("takes the named ranges and a four-digit year", () => {
    expect(parseStatsRange("week")).toBe("week");
    expect(parseStatsRange("month")).toBe("month");
    expect(parseStatsRange("all")).toBe("all");
    expect(parseStatsRange("2026")).toBe(2026);
  });

  test("refuses anything else", () => {
    expect(parseStatsRange("26")).toBeNull();
    expect(parseStatsRange("year")).toBeNull();
    expect(parseStatsRange("")).toBeNull();
  });
});

describe("streaks", () => {
  test("no plays: no streak", () => {
    expect(streaks([], "2026-03-10")).toEqual({ current: 0, best: 0 });
  });

  test("a run up to today is current", () => {
    expect(streaks(["2026-03-08", "2026-03-09", "2026-03-10"], "2026-03-10")).toEqual({
      current: 3,
      best: 3,
    });
  });

  test("a run up to yesterday still counts before today's first play", () => {
    expect(streaks(["2026-03-08", "2026-03-09"], "2026-03-10").current).toBe(2);
  });

  test("a gap of a day ends the run, and the best is kept", () => {
    const days = ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-08"];
    expect(streaks(days, "2026-03-10")).toEqual({ current: 0, best: 4 });
  });

  test("runs carry across months and years", () => {
    expect(streaks(["2025-12-31", "2026-01-01", "2026-01-02"], "2026-01-02").current).toBe(3);
    expect(streaks(["2026-02-28", "2026-03-01"], "2026-03-01").current).toBe(2);
  });
});

describe("parseDay", () => {
  test("takes a real day as YYYY-MM-DD", () => {
    expect(parseDay("2026-03-09")).toBe("2026-03-09");
    expect(parseDay("2024-02-29")).toBe("2024-02-29");
  });

  test("refuses other text and days that don't exist", () => {
    for (const raw of ["2026-3-9", "2026-02-30", "2025-02-29", "today", "2026-13-01"])
      expect(parseDay(raw)).toBeNull();
  });
});
