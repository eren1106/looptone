import { beforeEach, expect, test, vi } from "vitest";

/** A browser's history, which arrives a moment after it is told to move. */
class FakeHistory {
  entries: { state: unknown; url: string }[] = [{ state: null, url: "/library" }];
  at = 0;
  arrived = () => {};
  get state() {
    return this.entries[this.at]?.state ?? null;
  }
  get url() {
    return this.entries[this.at]?.url;
  }
  pushState(state: unknown, _: string, url = this.url ?? "") {
    this.entries.splice(this.at + 1, Number.POSITIVE_INFINITY, { state, url });
    this.at++;
  }
  replaceState(state: unknown, _: string, url = this.url ?? "") {
    this.entries[this.at] = { state, url };
  }
  go(by: number) {
    setTimeout(() => {
      if (!this.entries[this.at + by]) return;
      this.at += by;
      this.arrived();
    }, 5);
  }
}

let history: FakeHistory;
let back: typeof import("./back");

beforeEach(async () => {
  vi.useFakeTimers();
  history = new FakeHistory();
  vi.stubGlobal("history", history);
  vi.resetModules();
  back = await import("./back");
  history.arrived = () => void back.arrive();
});

const settled = () => vi.advanceTimersByTime(50);
/** A layer as a component has it: closing it ends it. */
function layer(name: string) {
  const it = { open: true, close: () => {} };
  const end = back.openLayer(name, () => it.close());
  it.close = () => {
    it.open = false;
    end();
  };
  return it;
}

test("Back closes the layer and stays on the screen", () => {
  const np = layer("now-playing");
  expect(history.entries).toHaveLength(2);
  history.go(-1);
  settled();
  expect(np.open).toBe(false);
  expect(history.at).toBe(0);
});

test("Back closes the layers one at a time, the last one first", () => {
  const np = layer("now-playing");
  const lyrics = layer("lyrics");
  history.go(-1);
  settled();
  expect([np.open, lyrics.open]).toEqual([true, false]);
  history.go(-1);
  settled();
  expect([np.open, history.at]).toEqual([false, 0]);
});

test("a layer closed by its own button leaves no entry to go back through", () => {
  const np = layer("now-playing");
  np.close();
  settled();
  expect(history.at).toBe(0);
});

test("two layers closed at once take both entries with them", () => {
  const np = layer("now-playing");
  const lyrics = layer("lyrics");
  lyrics.close();
  np.close();
  settled();
  expect(history.at).toBe(0);
});

test("a menu's item that opens a dialog hands its entry on", () => {
  const menu = layer("menu");
  menu.close();
  const dialog = layer("dialog");
  settled();
  expect([history.at, history.entries.length, dialog.open]).toEqual([1, 2, true]);
  history.go(-1);
  settled();
  expect([history.at, dialog.open]).toEqual([0, false]);
});

test("a menu's item that opens a screen: Back returns to the screen with the menu closed", () => {
  const menu = layer("menu");
  menu.close();
  back.openScreen(1, "/artist/a", () => {});
  settled();
  expect(history.entries.map((e) => e.url)).toEqual(["/library", "/artist/a"]);
  expect(history.at).toBe(1);
});

test("a screen opened while a layer's entry is being taken back waits for that", () => {
  const menu = layer("menu");
  menu.close();
  vi.advanceTimersByTime(1);
  back.openScreen(1, "/playlist/new", () => {});
  settled();
  expect(history.entries.map((e) => e.url)).toEqual(["/library", "/playlist/new"]);
  expect(history.at).toBe(1);
});

test("leaving a screen from a dialog over it skips the dialog", () => {
  back.openScreen(1, "/playlist/a", () => {});
  const dialog = layer("dialog");
  dialog.close();
  back.leaveScreen();
  settled();
  expect([history.at, history.url]).toEqual([0, "/library"]);
});

test("Forward to a layer that can't open again comes back from it", () => {
  const menu = layer("menu");
  history.go(-1);
  settled();
  history.go(1);
  settled();
  expect([menu.open, history.at]).toEqual([false, 0]);
});
