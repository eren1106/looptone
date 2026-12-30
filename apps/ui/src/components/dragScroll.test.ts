import { expect, test } from "vitest";
import { dragStep } from "./dragScroll";

const panel = { top: 0, bottom: 800 };
const long = { top: -500, bottom: 2000 };

test("a row dragged near an edge scrolls that way, faster nearer to it", () => {
  expect(dragStep(400, panel, long)).toBe(0);
  expect(dragStep(50, panel, long)).toBeLessThan(0);
  expect(dragStep(10, panel, long)).toBeLessThan(dragStep(50, panel, long));
  expect(dragStep(-100, panel, long)).toBe(dragStep(0, panel, long));
  expect(dragStep(790, panel, long)).toBe(-dragStep(10, panel, long));
});

test("it stops once the first or the last row is in view", () => {
  expect(dragStep(10, panel, { top: 100, bottom: 2000 })).toBe(0);
  expect(dragStep(790, panel, { top: -500, bottom: 700 })).toBe(0);
});
