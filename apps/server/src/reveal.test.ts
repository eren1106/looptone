import { expect, test } from "bun:test";
import { revealCommand } from "./reveal";

test("Windows picks the file out in Explorer, with the path as its own argument", () => {
  expect(revealCommand("C:\\Mock Music\\Mock Song.webm", "win32")).toEqual([
    "explorer.exe",
    "/select,",
    "C:\\Mock Music\\Mock Song.webm",
  ]);
});

test("macOS picks the file out in Finder; Linux opens its folder", () => {
  expect(revealCommand("/mock/music/song.webm", "darwin")).toEqual([
    "open",
    "-R",
    "/mock/music/song.webm",
  ]);
  expect(revealCommand("/mock/music/song.webm", "linux")).toEqual(["xdg-open", "/mock/music"]);
});
