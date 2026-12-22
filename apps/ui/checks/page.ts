// Runs in the browser. Opens the app in a frame and, at many sizes, measures the things that have
// broken before: see `problemsIn`. The frame's width is what the app's @media rules see.

export type Size = { width: number; height: number };
/** `needs`: what the screen shows once its data is there. */
export type Job = { path: string; needs: string; nowPlaying?: boolean; sizes: Size[] };
export type Found = Size & { path: string; nowPlaying: boolean; problem: string };

type Frame = { frame: HTMLIFrameElement; win: Window & typeof globalThis; doc: Document };

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

async function until(what: string, check: () => unknown, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(25);
  }
}

/** The app in a frame, with a song in the player. Songs never sound: play() does nothing. */
async function openApp(size: Size): Promise<Frame> {
  const frame = document.createElement("iframe");
  frame.style.cssText = `position:absolute;border:0;width:${size.width}px;height:${size.height}px`;
  frame.src = "/liked";
  document.body.append(frame);
  await new Promise((done) => frame.addEventListener("load", done, { once: true }));
  const win = frame.contentWindow as Frame["win"];
  const doc = win.document;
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
  // The browser says so on its next frame, which can take a second in a tab nobody looks at.
  const heard = new Promise((done) => dialog?.addEventListener("close", done, { once: true }));
  dialog?.close();
  await heard;
  await ask();
  app.frame.remove();
}

const must = (ok: unknown, what: string) => {
  if (!ok) throw new Error(what);
};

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
  const at = (index: number) => doc.querySelector<HTMLElement>(`.song-row[data-row="${index}"]`);
  const title = (index: number) => at(index)?.querySelector(".track-title")?.textContent;
  const drag = (type: string, el: HTMLElement | null) => {
    const dataTransfer = new win.DataTransfer();
    const clientY = (el?.getBoundingClientRect().bottom ?? 0) - 2;
    el?.dispatchEvent(
      new win.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientY }),
    );
    return sleep(50);
  };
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
  const grip = at(0)?.querySelector<HTMLElement>(".grip");
  grip?.focus();
  grip?.dispatchEvent(new win.KeyboardEvent("keydown", { key: "End", bubbles: true }));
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

export type Report = { done: boolean; looks: number; found: Found[]; errors: string[] };

declare global {
  interface Window {
    report?: Report;
    check: (jobs: Job[], playlist: string, long: string) => Promise<void>;
  }
}

window.check = async (jobs, playlist, long) => {
  const report: Report = { done: false, looks: 0, found: [], errors: [] };
  window.report = report;
  const failed = (e: unknown) => report.errors.push(String(e));
  // One at a time: frames of one site share a thread, so side by side they only wait on each other.
  await look(jobs, report).catch(failed);
  await reopenDialog(playlist).catch(failed);
  await longList(long).catch(failed);
  report.done = true;
};
