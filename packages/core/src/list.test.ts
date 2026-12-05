import { expect, test } from "bun:test";
import { insertNew, moveItem, removeAt } from "./list";

const self = (s: string) => s;

test("insertNew appends by default and skips items already in the list", () => {
  expect(insertNew(["a", "b"], ["c", "a", "d"], self)).toEqual(["a", "b", "c", "d"]);
});

test("insertNew keeps only the first of repeated new items", () => {
  expect(insertNew([], ["a", "a", "b"], self)).toEqual(["a", "b"]);
});

test("insertNew puts items at a position, clamped to the list", () => {
  expect(insertNew(["a", "c"], ["b"], self, 1)).toEqual(["a", "b", "c"]);
  expect(insertNew(["a"], ["b"], self, 99)).toEqual(["a", "b"]);
  expect(insertNew(["a"], ["b"], self, -3)).toEqual(["b", "a"]);
});

test("removeAt removes only the item at the index", () => {
  expect(removeAt(["a", "b", "a"], 2)).toEqual(["a", "b"]);
  expect(removeAt(["a"], 5)).toEqual(["a"]);
});

test("moveItem moves down and up so the item ends at the target index", () => {
  expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
  expect(moveItem(["a", "b", "c", "d"], 3, 1)).toEqual(["a", "d", "b", "c"]);
});

test("moveItem ignores indexes outside the list", () => {
  expect(moveItem(["a", "b"], 0, 2)).toEqual(["a", "b"]);
  expect(moveItem(["a", "b"], -1, 0)).toEqual(["a", "b"]);
  expect(moveItem(["a", "b"], 0.5, 1)).toEqual(["a", "b"]);
});
