// Try the iPhone app on a simulator: start a song, open another app, and see that the song plays on
// and the next one follows. `node scripts/try-ios.ts <app> <folder for pictures> [mock|youtube]`. Needs
// a Mac, and the app built with `tauri.ts ios --target aarch64-sim --debug --features mock`.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [app, pictures, library = "mock"] = process.argv.slice(2);
if (!app || !pictures)
  throw new Error("usage: node scripts/try-ios.ts <app> <folder> [mock|youtube]");
const ID = "app.looptone.ios";

/** What the page is asked every second: it presses play on a song, later drags the bar near its end. */
const SCRIPT = `(() => {
  const t = (window.tryTime = (window.tryTime ?? 0) + 1);
  const find = (css) => document.querySelector(css);
  // The first start asks for languages and artists.
  for (const b of document.querySelectorAll(".welcome button")) if (b.textContent === "Skip") b.click();
  const list = document.querySelectorAll('.main button[aria-label^="Play "]');
  if (!window.tryPlayed && t >= 3 && list.length) { window.tryPlayed = t; list[0].click(); }
  const bar = find('input[aria-label="Song position"]');
  // A finger that only touches the bar's handle, or comes down half a minute past it and goes to the
  // second "to". Safari moves the bar.
  const touch = (to) => {
    const { left, top, width, height } = bar.getBoundingClientRect();
    const DOT = 12;
    const x = (second) => left + DOT / 2 + (width - DOT) * (second * 1000 / Number(bar.max));
    const from = Number(bar.value) / 1000 + (to === undefined ? 0 : 30);
    const send = (type, second) => {
      const at = { pageX: x(second), pageY: top + height / 2, clientX: x(second), clientY: top + height / 2 };
      const finger = new Touch({ identifier: 7, target: bar, ...at });
      const on = type === "touchend" ? [] : [finger];
      bar.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: on, targetTouches: on, changedTouches: [finger] }));
    };
    const steps = [["touchstart", from], ...(to === undefined ? [] : [["touchmove", (from + to) / 2], ["touchmove", to]]), ["touchend", to ?? from]];
    steps.forEach((step, i) => setTimeout(() => send(...step), i * 50));
  };
  if (!window.tryBar && bar) {
    window.tryBar = [];
    for (const type of ["input", "change"]) bar.addEventListener(type, () => window.tryBar.push(type));
  }
  // On a phone the bar is on Now Playing.
  if (window.tryPlayed && t === window.tryPlayed + 6) find(".dock-song")?.click();
  if (window.tryPlayed && window.tryTouched === undefined && t >= window.tryPlayed + 8 && bar && !bar.disabled) {
    window.tryTouched = Number(bar.value) / 1000;
    window.tryTouchedAt = t;
    touch();
  }
  if (window.tryTouchedAt && !window.tryJumped && t >= window.tryTouchedAt + 7) {
    window.tryJumped = t;
    touch(Number(bar.max) / 1000 - 14);
  }
  const box = (css) => { const r = find(css)?.getBoundingClientRect(); return r && [r.top, r.bottom].map(Math.round); };
  // Long after the jump the app is back on the screen, with Now Playing open.
  if (window.tryJumped && !window.tryOpened && t >= window.tryJumped + 32) {
    window.tryOpened = t;
  }
  // There, set up karaoke, which then starts.
  const setUp = find(".karaoke-primary");
  if (setUp) setUp.click();
  else if (window.tryOpened && t >= window.tryOpened + 4 && !window.trySang) {
    window.trySang = t;
    find('.np-tools [aria-label="Karaoke, not set up"]')?.click();
  }
  return {
    t,
    song: find(".player-song .track-title")?.textContent ?? null,
    now: find(".time-now")?.textContent ?? null,
    length: bar ? Math.round(Number(bar.max) / 1000) : null,
    button: find(".play-btn")?.getAttribute("aria-label") ?? null,
    loading: find(".play-btn")?.getAttribute("aria-busy") ?? null,
    touched: window.tryTouched ?? null,
    bar: window.tryBar?.join(" ") ?? null,
    open: !!find(".np-head"),
    karaoke: find(".np-tools .karaoke-btn")?.getAttribute("aria-label") ?? null,
    sings: find(".np-tools .karaoke-btn")?.getAttribute("aria-pressed") ?? null,
    removing: !!find(".np-tools .karaoke-btn .spinner"),
    toast: find(".toast-region")?.textContent || null,
    hidden: document.hidden,
    songs: list.length,
    page: location.pathname,
    screen: [innerWidth, innerHeight],
    short: screen.height - innerHeight,
    main: box(".main"),
    dock: box(".dock"),
  };
})()`;

type Look = {
  t: number;
  song: string | null;
  now: string | null;
  length: number | null;
  button: string | null;
  /** Where the song was when a finger only touched the bar. */
  touched: number | null;
  open: boolean;
  short: number;
  main: number[] | null;
  hidden: boolean;
};

const simctl = (...args: string[]) =>
  execFileSync("xcrun", ["simctl", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    // It has hung for good before.
    timeout: 180_000,
  });
const picture = (name: string) => {
  mkdirSync(pictures, { recursive: true });
  simctl("io", "booted", "screenshot", "--type=jpeg", join(pictures, `${library}-${name}.jpg`));
};

const looks: Look[] = [];
/** What the app itself has printed. */
let said = "";
let log = "";
let read = 0;

/** Start the app, with a log of its own. */
function launch(): void {
  log = join(mkdtempSync(join(tmpdir(), "looptone-")), "log.txt");
  read = 0;
  looks.length = 0;
  const env = {
    ...process.env,
    SIMCTL_CHILD_LOOPTONE_TRY: SCRIPT,
    SIMCTL_CHILD_LOOPTONE_LOG: log,
    ...(library === "mock" ? { SIMCTL_CHILD_LOOPTONE_MOCK: "1" } : {}),
  };
  execFileSync("xcrun", ["simctl", "launch", "booted", ID], {
    env,
    stdio: "inherit",
    timeout: 180_000,
  });
}

/** Read what the app has printed since the last time. */
function hear(): void {
  if (!existsSync(log)) return;
  const all = readFileSync(log, "utf8");
  const lines = all.slice(read, all.lastIndexOf("\n") + 1).split("\n");
  read = all.lastIndexOf("\n") + 1;
  for (const line of lines.filter(Boolean)) {
    const look = line.match(/TRY (\{.*\})/)?.[1];
    console.log(look ? line : `APP ${line}`);
    if (!look) said += `${line}\n`;
    if (look) looks.push(JSON.parse(look));
  }
}

/** Where the app crashed, from the report macOS wrote, or that there is none. */
function crashStack(): string {
  const folder = join(homedir(), "Library/Logs/DiagnosticReports");
  const reports = existsSync(folder) ? readdirSync(folder).filter((f) => /looptone/i.test(f)) : [];
  const last = reports.at(-1);
  if (!last) return "error: no crash report";
  // The first line names the app; the rest is the report.
  const text = readFileSync(join(folder, last), "utf8");
  const report = JSON.parse(text.slice(text.indexOf("\n")));
  const thread = report.threads?.find((t: { triggered?: boolean }) => t.triggered);
  const frames = (thread?.frames ?? [])
    .slice(0, 30)
    .map((f: { symbol?: string }) => f.symbol ?? "?");
  const why = { exception: report.exception, termination: report.termination, asi: report.asi };
  return `error: crashed ${JSON.stringify(why)}\n${frames.join("\n")}`;
}

let paced = 0;
/** Say every ten seconds what keeps the Mac busy: a slow trial is the app's fault or the machine's. */
function pace(): void {
  if (Date.now() - paced < 10_000) return;
  paced = Date.now();
  const all = execFileSync("ps", ["-Aro", "%cpu,comm"], { encoding: "utf8" }).split("\n");
  const busy = all.slice(1, 6).map((l) => l.trim().replace(/ .*\//, " "));
  console.log(`PACE ${new Date().toISOString().slice(11, 19)} ${busy.join(", ")}`);
}

/** GitHub's machines can be slow. YouTube turns them away, so waiting longer for it is no use. */
const PATIENCE = library === "mock" ? 3 : 1;

async function until(what: string, seconds: number, done: (look: Look) => boolean): Promise<Look> {
  const start = Date.now();
  while (Date.now() - start < seconds * 1000 * PATIENCE) {
    hear();
    pace();
    const last = looks.at(-1);
    if (last && done(last)) {
      console.log(`PACE ${what}: ${Math.round((Date.now() - start) / 1000)} s`);
      return last;
    }
    await sleep(250);
  }
  picture("stuck");
  console.log(crashStack());
  const from = 'process == "Looptone" AND messageType >= 16';
  console.log(
    simctl(
      "spawn",
      "booted",
      "log",
      "show",
      "--last",
      "2m",
      "--style",
      "compact",
      "--predicate",
      from,
    ),
  );
  throw new Error(`It took too long: ${what}. Last seen: ${JSON.stringify(looks.at(-1))}`);
}

const seconds = (look: Look) => {
  const [m = 0, s = 0] = (look.now ?? "0:00").split(":").map(Number);
  return m * 60 + s;
};

/** End the app, if it runs. */
function end(): void {
  try {
    simctl("terminate", "booted", ID);
  } catch {
    // It has ended by itself.
  }
}

// A trial before this one may have left its songs.
try {
  simctl("uninstall", "booted", ID);
} catch {
  // It was not there.
}
simctl("install", "booted", app);
/** The made-up songs last three minutes, and nothing but their file says so. */
function checkLength({ song, length }: Look): void {
  if (library === "mock" && Math.abs((length ?? 0) - 180) > 1)
    throw new Error(`"${song}" lasts 180 s, and the app shows ${length}`);
}
// The page must fill the screen every time, and whether it did was once a matter of luck.
for (let i = 1; i <= (library === "mock" ? 5 : 0); i++) {
  launch();
  const look = await until(`launch ${i}`, 60, (l) => l.t >= 2 && !!l.main);
  console.log(`launch ${i}: ${look.short} too short`);
  if (look.short > 0) {
    picture("short");
    throw new Error(`The page is ${look.short} shorter than the screen`);
  }
  end();
}
launch();
try {
  const first = await until("a song plays", 60, (l) => l.button === "Pause" && seconds(l) >= 3);
  picture("playing");
  checkLength(first);
  await until(
    "the time goes on after a touch of the bar",
    30,
    (l) => l.touched !== null && seconds(l) >= l.touched + 3 && seconds(l) < l.touched + 20,
  );
  await until("the jump near the end", 30, (l) => seconds(l) >= (l.length ?? 0) - 15);
  // Another app on the screen: the page is hidden, and the sound must not care.
  simctl("launch", "booted", "com.apple.Preferences");
  const next = await until("the next song, in the background", 60, (l) => l.song !== first.song);
  checkLength(
    await until("the next song plays", 30, (l) => l.button === "Pause" && seconds(l) >= 5),
  );
  simctl("launch", "booted", ID);
  await until("Now Playing", 60, (l) => l.open);
  await sleep(3000);
  picture("now-playing");
  if (library === "mock") {
    await until("karaoke takes the singer out", 150, () => said.includes("karaoke plays"));
    const then = looks.at(-1);
    await until(
      "karaoke goes on",
      30,
      (l) => then !== undefined && seconds(l) >= seconds(then) + 5,
    );
    picture("karaoke");
  }
  console.log(`OK (${library}): "${first.song}", then "${next.song}", hidden: ${next.hidden}`);
} finally {
  end();
}
