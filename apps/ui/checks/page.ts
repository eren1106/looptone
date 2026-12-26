// Runs in the browser. Opens the app in a frame and, at many sizes, measures the things that have
// broken before: see `problemsIn`. The frame's width is what the app's @media rules see.
import { moveItem } from "@looptone/core";

export type Size = { width: number; height: number };
/** `needs`: what the screen shows once its data is there. */
export type Job = { path: string; needs: string; nowPlaying?: boolean; sizes: Size[] };
export type Found = Size & { path: string; nowPlaying: boolean; problem: string };

type Frame = { frame: HTMLIFrameElement; win: Window & typeof globalThis; doc: Document };

/** Let everything else that waits run once. */
const turn = () =>
  new Promise<void>((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => done();
    port2.postMessage(null);
  });

/** Not a timer: in a tab nobody looks at, those run once a second. */
async function sleep(ms: number): Promise<void> {
  const end = performance.now() + ms;
  do await turn();
  while (performance.now() < end);
}

async function until(what: string, check: () => unknown, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(25);
  }
}

async function openFrame(path: string, size: Size): Promise<Frame> {
  const frame = document.createElement("iframe");
  frame.style.cssText = `position:absolute;border:0;width:${size.width}px;height:${size.height}px`;
  frame.src = path;
  document.body.append(frame);
  await new Promise((done) => frame.addEventListener("load", done, { once: true }));
  const win = frame.contentWindow as Frame["win"];
  return { frame, win, doc: win.document };
}

/** The app in a frame, with a song in the player. Songs never sound: play() does nothing. */
async function openApp(size: Size): Promise<Frame> {
  const { frame, win, doc } = await openFrame("/liked", size);
  win.HTMLMediaElement.prototype.play = () => Promise.resolve();
  await until("the liked songs", () => doc.querySelector(".list-actions .pink-play:enabled"));
  doc.querySelector<HTMLElement>(".list-actions .pink-play:enabled")?.click();
  await until("a song in the player", () => doc.querySelector(".player-song"));
  return { frame, win, doc };
}

/** Go to a screen as Back does, and wait for it to stop changing. */
async function go({ win, doc }: Frame, path: string, needs: string): Promise<void> {
  win.history.pushState({ depth: 1 }, "", path);
  win.dispatchEvent(new win.PopStateEvent("popstate", { state: { depth: 1 } }));
  await until(`${needs} on ${path}`, () => doc.querySelector(`.main ${needs}`));
  const main = () => doc.querySelector(".main")?.innerHTML ?? "";
  let before = "";
  let same = 0;
  await until(`${path} to settle`, () => {
    const now = main();
    same = now === before ? same + 1 : 0;
    before = now;
    return same >= 6;
  });
}

const name = (el: Element): string => {
  const classes = [...el.classList].map((c) => `.${c}`).join("");
  const text = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 24);
  return `${el.tagName.toLowerCase()}${classes}${text ? ` "${text}"` : ""}`;
};

function problemsIn({ win, doc }: Frame): string[] {
  const found: string[] = [];
  // A fade-in counts as invisible until it ends, and it may never end in a tab nobody looks at.
  for (const animation of doc.getAnimations())
    if (animation.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY)
      animation.finish();
  const all = <T extends Element = HTMLElement>(selector: string) => [
    ...doc.querySelectorAll<T & HTMLElement>(selector),
  ];
  const shown = (el: Element) =>
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    el.getClientRects().length > 0 &&
    !el.closest(".sr-only, [inert]");
  const box = (el: Element) => el.getBoundingClientRect();
  const page = doc.documentElement;

  // Nothing scrolls sideways.
  if (page.scrollWidth > win.innerWidth) found.push(`the page is ${page.scrollWidth} wide`);
  for (const el of all(".main, .queue, .sidebar, .np").filter(shown))
    if (el.scrollWidth > el.clientWidth + 1)
      found.push(
        `${name(el).split(" ")[0]} scrolls sideways: ${el.scrollWidth} in ${el.clientWidth}`,
      );

  // The app stays inside its window.
  const shell = doc.querySelector<HTMLElement>(".shell");
  if (shell) {
    const minimum = Number.parseFloat(win.getComputedStyle(shell).minHeight) || 0;
    const room = Math.max(win.innerHeight, minimum);
    if (box(shell).height > room + 1) found.push(`the shell is ${box(shell).height} tall`);
    shell.scrollTop = 1000;
    if (shell.scrollTop > 0 || page.scrollHeight > room + 1) found.push("the app can slide up");
    shell.scrollTop = 0;
  }

  // A block in the main area keeps its height, however short the window.
  for (const el of all(".main > *").filter(shown))
    if (win.getComputedStyle(el).flexShrink !== "0") found.push(`${name(el)} can be squashed`);

  // Titles keep room to be read.
  for (const el of all(".ellipsis, .song-title, .track-title").filter(shown)) {
    const range = doc.createRange();
    range.selectNodeContents(el);
    const wanted = Math.min(range.getBoundingClientRect().width, 48);
    if (box(el).width < wanted - 1) found.push(`${name(el)} has ${Math.round(box(el).width)} px`);
  }

  // A song table's headings sit over their columns.
  for (const table of all(".songs")) {
    const [head, row] = [table.querySelector(".song-head"), table.querySelector(".song-row")];
    if (!head || !row || !shown(head)) continue;
    const columns = (el: Element) => win.getComputedStyle(el).gridTemplateColumns;
    if (columns(head) !== columns(row))
      found.push(`the headings' columns are ${columns(head)}, the rows' ${columns(row)}`);
  }

  // No two controls of a group cover each other. A text field may hold its own clear button.
  const controls = all("button, a, input[type=range]").filter(shown);
  const groups = new Map<Element | null, Element[]>();
  for (const el of controls)
    groups.set(el.parentElement, [...(groups.get(el.parentElement) ?? []), el]);
  for (const group of groups.values())
    for (const [i, a] of group.entries())
      for (const b of group.slice(i + 1)) {
        const [p, q] = [box(a), box(b)];
        const x = Math.min(p.right, q.right) - Math.max(p.left, q.left);
        const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
        if (x > 2 && y > 2) found.push(`${name(a)} covers ${name(b)}`);
      }

  // A group's title stands off from what it names.
  for (const legend of all("legend").filter(shown)) {
    const next = legend.nextElementSibling;
    if (next && box(next).top - box(legend).bottom < 8)
      found.push(`${name(legend)} touches what is below it`);
  }
  return found;
}

/** Look at each screen in one frame, at every size asked for. */
async function look(jobs: Job[], report: Report): Promise<void> {
  const app = await openApp({ width: 1280, height: 800 });
  for (const { path, needs, nowPlaying = false, sizes } of jobs) {
    app.frame.style.width = "1280px";
    await go(app, path, needs);
    if (nowPlaying) {
      app.doc.querySelector<HTMLElement>(".player-song")?.click();
      await until("Now Playing", () => app.doc.querySelector(".np-open"));
      await sleep(300);
    }
    for (const { width, height } of sizes) {
      app.frame.style.width = `${width}px`;
      app.frame.style.height = `${height}px`;
      report.looks++;
      for (const problem of new Set(problemsIn(app)))
        report.found.push({ path, nowPlaying, width, height, problem });
    }
  }
  app.frame.remove();
}

/** The landing site, at every size asked for. */
async function lookAtSite(sizes: Size[], report: Report): Promise<void> {
  const path = "/site/index.html";
  const app = await openFrame(path, sizes[0] as Size);
  for (const { width, height } of sizes) {
    app.frame.style.width = `${width}px`;
    app.frame.style.height = `${height}px`;
    report.looks++;
    for (const problem of new Set([...problemsIn(app), ...siteProblems(app)]))
      report.found.push({ path, nowPlaying: false, width, height, problem });
  }
  app.frame.remove();
}

/**
 * What the site's own layout has broken: its blocks lie on each other, or reach past the page.
 * Measured where they are laid out, before the entrance animations move them. The pictures at the
 * top overlap by design.
 */
function siteProblems({ win, doc }: Frame): string[] {
  const found: string[] = [];
  for (const parent of doc.querySelectorAll(
    ".top, .top > *, .band, .band *:not(.stage, .stage *)",
  )) {
    const blocks = [...parent.children].filter((el): el is HTMLElement => {
      if (!(el instanceof win.HTMLElement) || el.offsetWidth === 0) return false;
      const { position, display } = win.getComputedStyle(el);
      return /^(static|relative)$/.test(position) && !display.startsWith("inline");
    });
    for (const [i, a] of blocks.entries()) {
      if (a.getBoundingClientRect().width > win.innerWidth + 1)
        found.push(`${name(a)} is wider than the page`);
      for (const b of blocks.slice(i + 1)) {
        const across = (el: HTMLElement) =>
          [el.offsetLeft, el.offsetLeft + el.offsetWidth] as const;
        const down = (el: HTMLElement) => [el.offsetTop, el.offsetTop + el.offsetHeight] as const;
        const shared = (side: typeof across) =>
          Math.min(side(a)[1], side(b)[1]) - Math.max(side(a)[0], side(b)[0]);
        if (a.offsetParent === b.offsetParent && shared(across) > 2 && shared(down) > 2)
          found.push(`${name(a)} lies on ${name(b)}`);
      }
    }
  }
  return found;
}

/** A dialog the browser closes on its own can be opened again. */
async function reopenDialog(path: string): Promise<void> {
  const app = await openApp({ width: 1280, height: 800 });
  await go(app, path, ".song-row");
  const { doc } = app;
  const ask = async () => {
    doc.querySelector<HTMLElement>('.list-actions [aria-label^="More options"]')?.click();
    await until("the menu", () => doc.querySelector(".menu-danger"));
    doc.querySelector<HTMLElement>(".menu-danger")?.click();
    await until("the delete dialog", () => doc.querySelector("dialog[open]"), 2000);
  };
  await ask();
  const dialog = doc.querySelector<HTMLDialogElement>("dialog[open]");
  // The browser says so on its next frame, and a tab nobody looks at may get none: then say it.
  let heard = false;
  dialog?.addEventListener("close", () => {
    heard = true;
  });
  dialog?.close();
  await until("the close event", () => heard, 2000).catch(() =>
    dialog?.dispatchEvent(new app.win.Event("close")),
  );
  await ask();
  app.frame.remove();
}

const must = (ok: unknown, what: string) => {
  if (!ok) throw new Error(what);
};

/** The rows of the song table on screen, and the ways to move one. */
function songRows({ win, doc }: Frame) {
  const at = (index: number) => doc.querySelector<HTMLElement>(`.song-row[data-row="${index}"]`);
  const title = (row: Element | null) => row?.querySelector(".track-title")?.textContent;
  return {
    at,
    title: (index: number) => title(at(index)),
    titles: () => [...doc.querySelectorAll(".song-row")].map(title),
    drag(type: "dragstart" | "dragover" | "drop", el: HTMLElement | null) {
      const dataTransfer = new win.DataTransfer();
      const clientY = (el?.getBoundingClientRect().bottom ?? 0) - 2;
      el?.dispatchEvent(
        new win.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientY }),
      );
      return sleep(50);
    },
    press(index: number, key: string) {
      const grip = at(index)?.querySelector<HTMLElement>(".grip");
      grip?.focus();
      grip?.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true }));
      return sleep(50);
    },
  };
}

/**
 * What one song list can do, they all can: songs move and stay moved, the list starts over after
 * its last song, and it starts a radio.
 */
async function songLists(playlist: string): Promise<void> {
  for (const path of [playlist, "/liked", "/downloaded", "/local"]) {
    const here = (ok: unknown, what: string) => must(ok, `${path}: ${what}`);
    const open = async () => {
      const app = await openApp({ width: 1280, height: 800 });
      const sound = pretendSound(app.win);
      await go(app, path, ".song-row");
      return { app, sound, rows: songRows(app) };
    };
    const first = await open();
    const { rows, app } = first;
    let wanted = rows.titles();
    const last = wanted.length - 1;
    here(last > 3, "too few songs to move");
    const showsWanted = () => rows.titles().join("|") === wanted.join("|");

    // On Liked songs, the song in the player comes in on top during the drag, and shifts the rest.
    const heart = path === "/liked" && app.doc.querySelector<HTMLElement>(".player .like-btn");
    if (heart) heart.click();
    await sleep(50);
    await rows.drag("dragstart", rows.at(0));
    if (heart) heart.click();
    await sleep(50);
    here(showsWanted(), "a song liked again is not on top");
    const from = heart ? 1 : 0;
    here(rows.at(from)?.classList.contains("dragging"), "another song is being dragged");
    await rows.drag("dragover", rows.at(last));
    await rows.drag("drop", rows.at(last));
    wanted = moveItem(wanted, from, last);
    here(showsWanted(), "a song dragged to the end is not there");
    await rows.press(2, "ArrowUp");
    wanted = moveItem(wanted, 2, 1);
    here(showsWanted(), "a song moved up with the keys is not there");
    await rows.press(last, "Home");
    wanted = moveItem(wanted, last, 0);
    here(showsWanted(), "a song moved to the top with the keys is not there");
    await sleep(300);
    app.frame.remove();

    const again = await open();
    here(again.rows.titles().join("|") === wanted.join("|"), "the order is gone after a reload");
    const { doc, win } = again.app;
    // From the list's own button: its last song can be the one playing already, from another list.
    if (path !== "/liked") doc.querySelector<HTMLElement>(".list-actions .pink-play")?.click();
    await sleep(50);
    again.rows.at(last)?.querySelector<HTMLElement>(".row-play")?.click();
    await sleep(50);
    again.sound.log.playing?.dispatchEvent(new win.Event("ended"));
    await until(`${path} to start over`, () =>
      doc.querySelector(".song-row .num.active")?.closest('[data-row="0"]'),
    );
    doc.querySelector<HTMLElement>('.list-actions [aria-label^="More options"]')?.click();
    const radio = () =>
      [...doc.querySelectorAll<HTMLElement>(".menu-item")].find((item) =>
        item.textContent?.includes("Start radio"),
      );
    await until(`Start radio in the menu of ${path}`, radio);
    radio()?.click();
    await until(`the radio from ${path}`, () =>
      doc.body.textContent?.includes("Playing a radio from"),
    );
    again.app.frame.remove();
  }
}

/** A long list draws only some rows. Nobody may notice: scrolling, dragging or with the keys. */
async function longList(path: string): Promise<void> {
  const app = await openApp({ width: 1280, height: 800 });
  await go(app, path, ".song-row");
  const { win, doc } = app;
  doc.querySelector<HTMLElement>(".list-actions .pink-play:enabled")?.click();
  await until("the long queue", () => doc.querySelector(".queue-rows .qrow"));

  const songs = Number(doc.querySelector(".song-row")?.getAttribute("aria-setsize"));
  const drawn = () => [...doc.querySelectorAll<HTMLElement>(".song-row")];
  must(songs > 150 && drawn().length < songs / 2, `${drawn().length} of ${songs} rows are drawn`);

  // The browser tells the page about a scroll on its next frame. Do it now instead.
  const scrollTo = (scroller: HTMLElement, to: number) => {
    scroller.scrollTop = to;
    scroller.dispatchEvent(new win.Event("scroll"));
  };
  for (const [panel, list, row] of [
    [".main", ".song-list", "song-row"],
    [".queue", ".queue-rows", "qrow"],
  ] as const) {
    const scroller = doc.querySelector<HTMLElement>(panel) as HTMLElement;
    const height = scroller.scrollHeight;
    for (let i = 0; i <= 60; i++) {
      scrollTo(scroller, i === 60 ? height : Math.random() * height);
      must(Math.abs(scroller.scrollHeight - height) < 2, `${panel} changed height as it scrolled`);
      const [screen, rows] = [scroller, doc.querySelector(list) as Element].map((el) =>
        el.getBoundingClientRect(),
      ) as [DOMRect, DOMRect];
      // Every 20 px down the part of the list on the screen, there is a row. 4 px part them.
      const top = Math.max(screen.top, rows.top) + 10;
      for (let y = top; y < Math.min(screen.bottom, rows.bottom) - 10; y += 20) {
        const hit = [y, y + 5].some((at) =>
          doc.elementFromPoint(rows.left + rows.width / 2, at)?.closest(`.${row}`),
        );
        must(hit, `${panel} shows a hole at ${Math.round(scroller.scrollTop)} of ${height}`);
      }
    }
  }

  // A row being dragged stays, however far the list scrolls: without it the drag never ends.
  const main = doc.querySelector<HTMLElement>(".main") as HTMLElement;
  const { at, title, drag, press } = songRows(app);
  scrollTo(main, 0);
  const [first, second] = [title(0), title(1)];
  await drag("dragstart", at(0));
  scrollTo(main, main.scrollHeight);
  must(at(0), "the dragged row is gone");
  await drag("dragover", at(songs - 1));
  await drag("drop", at(songs - 1));
  must(title(songs - 1) === first, "a row dragged to the end is not there");
  scrollTo(main, 0);
  must(title(0) === second, "the next song did not move up");

  // Moved with the keys, a row keeps focus and comes into view.
  await press(0, "End");
  await until("the moved row to have focus", () => {
    const row = doc.activeElement?.closest<HTMLElement>(".song-row");
    return row?.dataset.row === String(songs - 1) && title(songs - 1) === second;
  });
  // Any row with focus still has it once the list has scrolled away.
  scrollTo(main, 0);
  at(3)?.querySelector<HTMLElement>(".like-btn")?.focus();
  scrollTo(main, main.scrollHeight / 2);
  scrollTo(main, main.scrollHeight);
  must(at(3)?.contains(doc.activeElement), "scrolling took the focus away");
  app.frame.remove();
}

/** Audio elements that only pretend to play: the check moves their clock, and hears every start. */
function pretendSound(win: Frame["win"]) {
  type Sound = { paused: boolean; at: number; jumpingTo: number | null };
  const sounds = new WeakMap<HTMLMediaElement, Sound>();
  const of = (el: HTMLMediaElement): Sound => {
    const sound = sounds.get(el) ?? { paused: true, at: 0, jumpingTo: null };
    sounds.set(el, sound);
    return sound;
  };
  const log = { starts: 0, slowJumps: false, playing: null as HTMLMediaElement | null };
  const tell = (el: HTMLMediaElement, ...types: string[]) => {
    for (const type of types) el.dispatchEvent(new win.Event(type));
  };
  const proto = win.HTMLMediaElement.prototype;
  proto.play = function () {
    of(this).paused = false;
    log.playing = this;
    tell(this, "play", "playing");
    return Promise.resolve();
  };
  proto.pause = function () {
    if (of(this).paused) return;
    of(this).paused = true;
    tell(this, "pause");
  };
  Object.defineProperties(proto, {
    duration: { get: () => 180, configurable: true },
    readyState: { get: () => 4, configurable: true },
    error: { get: () => null, configurable: true },
  });
  Object.defineProperty(proto, "paused", {
    get(this: HTMLMediaElement) {
      return of(this).paused;
    },
  });
  Object.defineProperty(proto, "currentTime", {
    get(this: HTMLMediaElement) {
      return of(this).at;
    },
    set(this: HTMLMediaElement, to: number) {
      const sound = of(this);
      if (to === 0) log.starts++;
      if (log.slowJumps) sound.jumpingTo = to;
      else sound.at = to;
    },
  });
  return {
    log,
    /** Where the song is, in seconds. */
    at: () => (log.playing ? of(log.playing).at : 0),
    /** The song plays on for `seconds`; a slow jump lands first if `land`. */
    pass(seconds: number, land = false) {
      const el = log.playing;
      if (!el) return;
      const sound = of(el);
      if (land && sound.jumpingTo !== null) {
        sound.at = sound.jumpingTo;
        sound.jumpingTo = null;
      }
      sound.at += seconds;
      tell(el, "timeupdate");
    },
  };
}

/**
 * Every play button says what the player does, pressing the song that plays never starts it over,
 * and nothing else on the page does either.
 */
async function playButtons(path: string): Promise<void> {
  const app = await openApp({ width: 1280, height: 800 });
  const sound = pretendSound(app.win);
  await go(app, path, ".song-row");
  const { doc } = app;
  const get = (selector: string) => {
    const el = doc.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`No ${selector} on the page`);
    return el;
  };
  const rowButton = (row: number) => get(`.song-row[data-row="${row}"] .row-play`);
  const list = () => get(".list-actions .pink-play");
  const bar = () => get(".player .play-btn");
  const saysPause = (el: Element) => el.getAttribute("aria-label")?.startsWith("Pause") === true;

  let playing = 0;
  let paused = false;
  rowButton(0).click();
  await sleep(20);
  const steps: string[] = ["row 0"];
  for (let i = 0; i < 120; i++) {
    sound.pass(3);
    const [starts, at] = [sound.log.starts, sound.at()];
    const pick = Math.floor(Math.random() * 7);
    let sameSong = true;
    if (pick <= 1) {
      const row = Math.random() < 0.4 ? playing : Math.floor(Math.random() * 8);
      steps.push(`row ${row}`);
      rowButton(row).click();
      sameSong = row === playing;
      paused = sameSong ? !paused : false;
      playing = row;
    } else if (pick === 2 || pick === 3) {
      steps.push(pick === 2 ? "list" : "bar");
      (pick === 2 ? list() : bar()).click();
      paused = !paused;
    } else if (pick === 4) {
      steps.push("like");
      get(`.song-row[data-row="${i % 8}"] .like-btn`).click();
    } else {
      const name = pick === 5 ? "Queue" : "Shuffle";
      steps.push(name);
      get(`.player [aria-label="${name}"]`).click();
    }
    await sleep(10);
    const after = steps.slice(-6).join(", ");
    must(saysPause(bar()) === !paused, `the player's button is wrong after ${after}`);
    must(saysPause(list()) === !paused, `the list's button is wrong after ${after}`);
    for (let row = 0; row < 8; row++)
      must(
        saysPause(rowButton(row)) === (row === playing && !paused),
        `row ${row}'s button is wrong after ${after}`,
      );
    if (sameSong) {
      must(sound.log.starts === starts, `the song started over after ${after}`);
      must(sound.at() === at, `the song moved after ${after}`);
    } else must(sound.log.starts === starts + 1, `a song started twice after ${after}`);
  }

  // The time bar stays where it was let go, even while the jump takes its time, then moves on.
  if (paused) bar().click();
  sound.log.slowJumps = true;
  const slider = get(".player .progress .slider") as HTMLInputElement;
  const captured: number[] = [];
  slider.setPointerCapture = (id) => captured.push(id);
  const setValue = Object.getOwnPropertyDescriptor(
    app.win.HTMLInputElement.prototype,
    "value",
  )?.set;
  for (const to of [150, 20, 90]) {
    slider.dispatchEvent(new app.win.PointerEvent("pointerdown", { bubbles: true, pointerId: 7 }));
    setValue?.call(slider, String(to * 1000));
    slider.dispatchEvent(new app.win.Event("input", { bubbles: true }));
    sound.pass(1);
    await sleep(10);
    must(Number(slider.value) === to * 1000, "the time bar left the pointer while dragging");
    slider.dispatchEvent(new app.win.PointerEvent("pointerup", { bubbles: true, pointerId: 7 }));
    for (let i = 0; i < 4; i++) {
      sound.pass(0.2);
      await sleep(10);
      must(Number(slider.value) === to * 1000, "the time bar jumped back while the song caught up");
    }
    sound.pass(0, true);
    await sleep(10);
    sound.pass(5);
    await sleep(10);
    must(Number(slider.value) === (to + 5) * 1000, "the time bar stopped following the song");
  }
  must(captured.length === 3, "a drag that ends off the time bar would be lost");
  app.frame.remove();
}

export type Report = {
  done: boolean;
  looks: number;
  found: Found[];
  errors: string[];
  /** Each step begun, and when, in seconds. */
  steps: { name: string; at: number }[];
};

declare global {
  interface Window {
    report?: Report;
    check: (jobs: Job[], site: Size[], playlist: string, long: string) => Promise<void>;
  }
}

window.check = async (jobs, site, playlist, long) => {
  const report: Report = { done: false, looks: 0, found: [], errors: [], steps: [] };
  window.report = report;
  const start = performance.now();
  // One at a time: frames of one site share a thread, so side by side they only wait on each other.
  const steps: [string, () => Promise<void>][] = [
    ["screens", () => look(jobs, report)],
    ["landing site", () => lookAtSite(site, report)],
    ["dialog", () => reopenDialog(playlist)],
    ["song lists", () => songLists(playlist)],
    ["long list", () => longList(long)],
    ["play buttons", () => playButtons(playlist)],
  ];
  for (const [name, step] of steps) {
    report.steps.push({ name, at: Math.round((performance.now() - start) / 1000) });
    await step().catch((e: unknown) => report.errors.push(`${name}: ${e}`));
    // What a failed step left open would only slow down the next.
    document.body.replaceChildren();
  }
  report.done = true;
};
