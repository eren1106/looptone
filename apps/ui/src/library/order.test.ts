import { expect, test } from "bun:test";
import { moveItem, type Track, type VideoId } from "@looptone/core";
import { dropIndex, isQueued } from "./order";

const rows = ["a", "b", "c", "d"];
const drop = (from: number, over: number, after: boolean) =>
  moveItem(rows, from, dropIndex(from, over, after));

test("dropping on the upper half of a row puts the dragged row before it", () => {
  expect(drop(0, 2, false)).toEqual(["b", "a", "c", "d"]);
  expect(drop(3, 1, false)).toEqual(["a", "d", "b", "c"]);
});

test("dropping on the lower half of a row puts the dragged row after it", () => {
  expect(drop(0, 2, true)).toEqual(["b", "c", "a", "d"]);
  expect(drop(0, 3, true)).toEqual(["b", "c", "d", "a"]);
  expect(drop(3, 0, true)).toEqual(["a", "d", "b", "c"]);
});

test("dropping a row on itself or next to its own slot changes nothing", () => {
  expect(dropIndex(1, 1, false)).toBe(1);
  expect(dropIndex(1, 1, true)).toBe(1);
  expect(dropIndex(1, 0, true)).toBe(1);
  expect(dropIndex(1, 2, false)).toBe(1);
});

const song = (id: string) => ({ videoId: id.padEnd(11, "_") as VideoId }) as Track;

test("a list is queued only when the queue holds exactly its songs in order", () => {
  const list = [song("a"), song("b")];
  expect(isQueued([song("a"), song("b")], list)).toBe(true);
  expect(isQueued([song("b"), song("a")], list)).toBe(false);
  expect(isQueued([song("a"), song("b"), song("c")], list)).toBe(false);
  expect(isQueued([], [])).toBe(false);
});
