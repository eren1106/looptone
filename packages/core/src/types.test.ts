import { expect, test } from "bun:test";
import { parseVideoId } from "./types";

test("parseVideoId accepts an 11-character YouTube id", () => {
  expect<string | null>(parseVideoId("jNQXAC9IVRw")).toBe("jNQXAC9IVRw");
  expect<string | null>(parseVideoId("a_b-c_d-e_f")).toBe("a_b-c_d-e_f");
});

test("parseVideoId rejects other shapes", () => {
  for (const bad of ["", "short", "jNQXAC9IVRw1", "jNQXAC9IV w", "https://youtu.be/x"]) {
    expect(parseVideoId(bad)).toBeNull();
  }
});
