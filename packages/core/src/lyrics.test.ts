import { describe, expect, test } from "bun:test";
import { currentLine } from "./lyrics";

describe("currentLine", () => {
  const lines = [1000, 3000, 5000].map((ms) => ({ ms, text: "Mock" }));
  test("is -1 before the first line", () => expect(currentLine(lines, 999)).toBe(-1));
  test("is the last line that started", () => {
    expect(currentLine(lines, 1000)).toBe(0);
    expect(currentLine(lines, 4999)).toBe(1);
    expect(currentLine(lines, 60000)).toBe(2);
  });
  test("is -1 with no lines", () => expect(currentLine([], 5000)).toBe(-1));
});
