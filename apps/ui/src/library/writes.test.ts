import { expect, test } from "bun:test";
import { createWrites } from "./writes";

/** A write the test finishes by hand. */
function gate<T>() {
  let open: (value: T) => void = () => {};
  let fail: (error: unknown) => void = () => {};
  const promise = new Promise<T>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
}

test("writes for one key run in order even when the first is slower", async () => {
  const { run } = createWrites();
  const order: string[] = [];
  const slow = gate<string>();
  const first = run("a", () => {
    order.push("first starts");
    return slow.promise;
  });
  const second = run("a", async () => {
    order.push("second starts");
    return "second";
  });
  await Promise.resolve();
  expect(order).toEqual(["first starts"]);
  slow.open("first");
  expect(await first).toEqual({ ok: true, value: "first", last: false });
  expect(await second).toEqual({ ok: true, value: "second", last: true });
  expect(order).toEqual(["first starts", "second starts"]);
});

test("writes for different keys do not wait for each other", async () => {
  const { run } = createWrites();
  const slow = gate<string>();
  void run("a", () => slow.promise);
  expect(await run("b", async () => "b")).toEqual({ ok: true, value: "b", last: true });
  slow.open("a");
});

test("a failed write reports its error and does not stop the next one", async () => {
  const { run } = createWrites();
  const failing = gate<string>();
  const first = run("a", () => failing.promise);
  const second = run("a", async () => "ok");
  failing.fail(new Error("offline"));
  expect(await first).toMatchObject({ ok: false, last: false });
  expect(await second).toEqual({ ok: true, value: "ok", last: true });
});

test("a key that went quiet starts a fresh run", async () => {
  const { run } = createWrites();
  await run("a", async () => 1);
  expect(await run("a", async () => 2)).toEqual({ ok: true, value: 2, last: true });
});
