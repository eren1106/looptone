import { expect, test } from "vitest";
import { HttpError } from "../api";
import { NO_YOUTUBE, searchFailure } from "./Status";

test("a search the server answered with 502 says YouTube is out of reach, and what still works", () => {
  const text = searchFailure(new HttpError(502, "/api/search"));
  expect(text).toContain("internet connection");
  expect(text).toContain(NO_YOUTUBE);
});

test("a search YouTube refused doesn't blame the connection or the server", () => {
  const text = searchFailure(new HttpError(429, "/api/search"));
  expect(text).toContain("YouTube is refusing searches");
  expect(text).not.toContain("server");
});

test("a search that never reached the server says to check the server", () => {
  expect(searchFailure(new TypeError("Failed to fetch"))).toContain("Looptone server is running");
  expect(searchFailure(new HttpError(500, "/api/search"))).toContain("Looptone server is running");
});
