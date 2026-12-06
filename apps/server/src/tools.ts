// yt-dlp is what plays every song, and YouTube changes often break old copies of it. This says
// how old the owner's copy is, and updates it in place when yt-dlp can update itself.
import { Hono } from "hono";
import { execYtDlp, type YtDlp } from "./streams";

export type YtDlpStatus = {
  /** The version yt-dlp reports, such as "2026.08.19". Null when it is missing or will not run. */
  version: string | null;
  /** The newest release on GitHub. Null when GitHub could not be reached. */
  latest: string | null;
  /** True when a newer release is out, or, with no word from GitHub, when it is 90 days old. */
  outdated: boolean;
};

export type UpdateResult =
  | { ok: true; status: YtDlpStatus }
  /** `message` is yt-dlp's own reason, such as which package manager installed it. */
  | { ok: false; message: string; status: YtDlpStatus };

const LATEST_URL = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";
/** GitHub is asked at most this often: a release a few hours old can wait. */
const LATEST_TTL_MS = 6 * 60 * 60 * 1000;
/** yt-dlp warns that a copy is too old from this age on. */
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/** The day a version was released: "2026.08.19" and "2026.08.19.1" are 19 August 2026. */
const releasedAt = (version: string): number | null => {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})/.exec(version);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

/** Versions are dates with an optional build number, so they order as numbers part by part. */
export function isOlder(version: string, than: string): boolean {
  const a = version.split(".").map(Number);
  const b = than.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}

export function isOutdated(version: string | null, latest: string | null, now: number): boolean {
  if (!version) return false;
  if (latest) return isOlder(version, latest);
  const at = releasedAt(version);
  return at !== null && now - at > MAX_AGE_MS;
}

/** The line that says why an update failed, without yt-dlp's "ERROR: " prefix. */
const reason = (text: string): string =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("WARNING:"))
    .map((l) => l.replace(/^ERROR:\s*/, ""))
    .at(-1) ?? "yt-dlp did not say why";

export function createTools({
  ytDlp = execYtDlp,
  fetch: fetchFn = fetch,
  now = Date.now,
}: {
  ytDlp?: YtDlp;
  fetch?: typeof fetch;
  now?: () => number;
} = {}) {
  let latest: { version: string; at: number } | null = null;
  let updating: Promise<UpdateResult> | null = null;

  async function installed(): Promise<string | null> {
    try {
      const { out, code } = await ytDlp(["--version"]);
      return code === 0 ? out.trim() || null : null;
    } catch {
      return null; // Not installed: there is nothing to run.
    }
  }

  async function newest(): Promise<string | null> {
    if (latest && now() - latest.at < LATEST_TTL_MS) return latest.version;
    try {
      const res = await fetchFn(LATEST_URL, {
        headers: { accept: "application/vnd.github+json", "user-agent": "Looptone" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return latest?.version ?? null;
      const tag = ((await res.json()) as { tag_name?: unknown }).tag_name;
      if (typeof tag !== "string" || !releasedAt(tag)) return latest?.version ?? null;
      latest = { version: tag, at: now() };
      return tag;
    } catch {
      return latest?.version ?? null; // Offline: the age alone decides.
    }
  }

  async function status(): Promise<YtDlpStatus> {
    const [version, newestVersion] = await Promise.all([installed(), newest()]);
    return { version, latest: newestVersion, outdated: isOutdated(version, newestVersion, now()) };
  }

  async function runUpdate(): Promise<UpdateResult> {
    let result: { out: string; err: string; code: number };
    try {
      result = await ytDlp(["--update"]);
    } catch (e) {
      return { ok: false, message: (e as Error).message, status: await status() };
    }
    const after = await status();
    if (result.code === 0) return { ok: true, status: after };
    return { ok: false, message: reason(`${result.out}\n${result.err}`), status: after };
  }

  return {
    status,
    /** One update at a time: a second click waits for the first. */
    update(): Promise<UpdateResult> {
      updating ??= runUpdate().finally(() => {
        updating = null;
      });
      return updating;
    },
  };
}

export type Tools = ReturnType<typeof createTools>;

export function toolsRoutes(tools: Tools) {
  const app = new Hono();
  app.get("/tools/yt-dlp", async (c) => c.json(await tools.status()));
  app.post("/tools/yt-dlp/update", async (c) => {
    const result = await tools.update();
    return c.json(result, result.ok ? 200 : 409);
  });
  return app;
}
