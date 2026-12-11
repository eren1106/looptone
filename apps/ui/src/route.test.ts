import { describe, expect, test } from "bun:test";
import type { PlaylistId } from "@looptone/core";
import { parseUrl, type Route, routeUrl } from "./route";

const parse = (href: string) => {
  const url = new URL(href, "http://localhost");
  return parseUrl({ pathname: url.pathname, search: url.search });
};

describe("routeUrl and parseUrl", () => {
  const cases: [Route, string][] = [
    [{ name: "home" }, "/"],
    [{ name: "search" }, "/search"],
    [{ name: "library" }, "/library"],
    [{ name: "liked" }, "/liked"],
    [{ name: "downloaded" }, "/downloaded"],
    [{ name: "local" }, "/local"],
    [{ name: "taste" }, "/taste"],
    [{ name: "playlist", id: "pl-1" as PlaylistId }, "/playlist/pl-1"],
    [{ name: "artist", id: "UCmock" }, "/artist/UCmock"],
    [{ name: "album", id: "MPREmock" }, "/album/MPREmock"],
    [{ name: "stats", range: "week" }, "/stats/week"],
    [{ name: "stats", range: "month" }, "/stats/month"],
    [{ name: "stats", range: "all" }, "/stats/all"],
    [{ name: "stats", range: 2025 }, "/stats/2025"],
    [{ name: "settings" }, "/settings"],
    [{ name: "settings", section: "karaoke" }, "/settings/karaoke"],
  ];
  for (const [route, url] of cases)
    test(url, () => {
      expect(routeUrl(route)).toBe(url);
      expect(parse(url)).toEqual({ route, query: "" });
    });

  test("Search keeps its text in the URL", () => {
    const url = routeUrl({ name: "search" }, "Mock Song & co");
    expect(url).toBe("/search?q=Mock+Song+%26+co");
    expect(parse(url)).toEqual({ route: { name: "search" }, query: "Mock Song & co" });
  });

  test("blank search text leaves the URL bare", () => {
    expect(routeUrl({ name: "search" }, "   ")).toBe("/search");
  });

  test("ids with odd characters survive the trip", () => {
    const route: Route = { name: "artist", id: "a/b c?d" };
    expect(parse(routeUrl(route))?.route).toEqual(route);
  });

  test("a new playlist reloads as a normal one", () => {
    const url = routeUrl({ name: "playlist", id: "pl-1" as PlaylistId, fresh: true });
    expect(parse(url)?.route).toEqual({ name: "playlist", id: "pl-1" as PlaylistId });
  });

  test("a trailing slash names the same screen", () => {
    expect(parse("/library/")?.route).toEqual({ name: "library" });
  });

  test("paths that name no screen", () => {
    for (const url of [
      "/nope",
      "/library/extra",
      "/artist",
      "/artist/a/b",
      "/stats/yesterday",
      "/settings/nope",
      "/playlist/%E0",
    ])
      expect(parse(url)).toBeNull();
  });
});
