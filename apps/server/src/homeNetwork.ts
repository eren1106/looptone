import type { Database } from "bun:sqlite";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import type { HomeNetwork } from "@looptone/core";
import type { Server, WebSocketHandler } from "bun";
import { Hono } from "hono";
import { getConnInfo } from "hono/bun";

export type AddressKind = "loopback" | "private" | "public";

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEXTET = /^[0-9a-f]{1,4}$/;

/**
 * Where a request comes from, by its remote address: this computer, the home network (10/8,
 * 172.16/12, 192.168/16, fc00::/7, fe80::/10), or anywhere else. Anything unclear is "public".
 */
export function addressKind(address: string): AddressKind {
  const ip = address.toLowerCase().replace(/^::ffff:(?=[\d.]+$)/, "");
  const v4 = IPV4.exec(ip);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
    if ([a, b, c, d].some((n) => n > 255)) return "public";
    if (a === 127) return "loopback";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "private";
    return "public";
  }
  if (ip === "::1") return "loopback";
  const first = ip.split(":")[0] ?? "";
  if (!ip.includes(":") || !HEXTET.test(first)) return "public";
  const hextet = Number.parseInt(first, 16);
  return (hextet & 0xfe00) === 0xfc00 || (hextet & 0xffc0) === 0xfe80 ? "private" : "public";
}

/** Compare a secret a device sent with the real one in constant time, whatever their lengths. */
export function sameSecret(given: string, secret: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(given), digest(secret)) && secret.length > 0;
}

const COOKIE = "looptone_pair";

/** Whether a request's Cookie header carries the pairing token. */
export function hasPairing(cookieHeader: string | null, token: string): boolean {
  for (const part of (cookieHeader ?? "").split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === COOKIE && sameSecret(value.join("="), token)) return true;
  }
  return false;
}

/** This computer's IPv4 addresses on a home network, the likeliest Wi-Fi address first. */
export function lanAddresses(interfaces = networkInterfaces()): string[] {
  const rank = (ip: string) => (ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : 2);
  const found = Object.values(interfaces)
    .flatMap((list) => list ?? [])
    .filter((i) => !i.internal && i.family === "IPv4" && addressKind(i.address) === "private")
    .map((i) => i.address);
  return [...new Set(found)].sort((a, b) => rank(a) - rank(b));
}

/** A page from this computer may use the server; a site that resolves to 127.0.0.1 may not. */
function loopbackHost(url: string): boolean {
  const name = new URL(url).hostname;
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name === "[::1]" ||
    addressKind(name) === "loopback"
  );
}

const CODE_DIGITS = 8;
/** After this many wrong codes in a row, the code changes, so guessing it gets nowhere. */
const MAX_WRONG = 5;
const YEAR_S = 365 * 24 * 60 * 60;
const SETTING = "home_network";

type Stored = { on: boolean; token: string };

const newToken = () => randomBytes(32).toString("base64url");

/** The saved setting, or off with a new token when there is none or it does not parse. */
function parseStored(json: string | undefined): Stored {
  try {
    const { on, token } = JSON.parse(json ?? "null") as Partial<Stored>;
    if (typeof on === "boolean" && typeof token === "string" && token.length >= 32)
      return { on, token };
  } catch {
    // Fall through to the default.
  }
  return { on: false, token: newToken() };
}
const newCode = () => String(randomInt(0, 10 ** CODE_DIGITS)).padStart(CODE_DIGITS, "0");

type Handle<T> = (req: Request, server: Server<T>) => Response | undefined | Promise<Response>;

type Options<T> = {
  db: Database;
  port: number;
  /** Every request that passes the checks: the app, and the WebSocket upgrade. */
  handle: Handle<T>;
  websocket: WebSocketHandler<T>;
  /** The names of the remotes connected now. */
  devices: () => string[];
};

/**
 * Access from the home network, off by default. The server always listens on 127.0.0.1, where
 * requests need no pairing, so the desktop window keeps working. Turned on, it also listens on
 * this computer's home network addresses, where a device must pair once with a code. Requests
 * from outside private address ranges are refused on every listener.
 */
export function createHomeNetwork<T>({ db, port, handle, websocket, devices }: Options<T>) {
  const q = {
    get: db.prepare<{ value: string }, { key: string }>(
      "SELECT value FROM settings WHERE key = $key",
    ),
    save: db.prepare(
      `INSERT INTO settings (key, value) VALUES ($key, $value)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ),
  };
  let stored = parseStored(q.get.get({ key: SETTING })?.value);
  const save = (next: Stored) => {
    stored = next;
    q.save.run({ key: SETTING, value: JSON.stringify(next) });
  };

  let code = newCode();
  let wrong = 0;
  /** Right codes pair one device each: the code changes after it is used, and after wrong tries. */
  const checkCode = (given: string): boolean => {
    const ok = sameSecret(given.replace(/\D/g, ""), code);
    if (ok || ++wrong >= MAX_WRONG) {
      code = newCode();
      wrong = 0;
    }
    return ok;
  };

  async function pair(req: Request): Promise<Response> {
    const given =
      req.method === "POST"
        ? String((await req.formData().catch(() => null))?.get("code") ?? "")
        : new URL(req.url).searchParams.get("code");
    if (given === null) return pairPage(200);
    if (!checkCode(given)) return pairPage(401, WRONG_CODE);
    const cookie = `${COOKIE}=${stored.token}; Path=/; Max-Age=${YEAR_S}; HttpOnly; SameSite=Lax`;
    return seeOther("/", { "set-cookie": cookie });
  }

  async function guard(req: Request, server: Server<T>): Promise<Response | undefined> {
    const kind = addressKind(server.requestIP(req)?.address ?? "");
    if (kind === "public") return refuse(403, OUTSIDE);
    if (kind === "loopback")
      return loopbackHost(req.url) ? handle(req, server) : refuse(403, OUTSIDE);
    if (!stored.on) return refuse(403, OUTSIDE);
    const { pathname } = new URL(req.url);
    const paired = hasPairing(req.headers.get("cookie"), stored.token);
    if (pathname === "/pair") return paired ? seeOther("/") : pair(req);
    if (!paired) {
      const app = ["/api/", "/stream/", "/video/", "/ws"].some((p) => pathname.startsWith(p));
      return app ? refuse(401, "Pair this device first.") : seeOther("/pair");
    }
    return handle(req, server);
  }

  const serve = (hostname: string) =>
    Bun.serve<T>({ hostname, port, idleTimeout: 0, fetch: guard, websocket });

  let lan: { address: string; server: Server<T> }[] = [];
  let wanted = "";
  /** Listen on the home network addresses this computer has now, or on none while off. */
  function syncListeners(): void {
    const want = stored.on ? lanAddresses() : [];
    if (want.join() === wanted) return;
    wanted = want.join();
    for (const { server } of lan) server.stop(true);
    lan = [];
    for (const address of want) {
      try {
        lan.push({ address, server: serve(address) });
      } catch (e) {
        console.warn(`Couldn't listen on ${address}:${port}:`, (e as Error).message);
      }
    }
  }

  function status(): HomeNetwork {
    syncListeners();
    return {
      on: stored.on,
      urls: lan.map(({ address }) => `http://${address}:${port}`),
      code: stored.on ? code : null,
      devices: devices(),
    };
  }

  /** Turning it off also unpairs every device: the next time, each pairs again. */
  function setOn(on: boolean): HomeNetwork {
    if (on !== stored.on) save({ on, token: on ? stored.token : newToken() });
    code = newCode();
    wrong = 0;
    return status();
  }

  const routes = new Hono();
  // Only this computer turns home network access on or off, and sees the code.
  routes.use("/home-network", async (c, next) => {
    if (addressKind(getConnInfo(c).remote.address ?? "") !== "loopback")
      return c.json({ error: "Only on this computer." }, 403);
    await next();
  });
  routes.get("/home-network", (c) => c.json(status()));
  routes.put("/home-network", async (c) => {
    const body = await c.req.json<{ on?: unknown }>().catch(() => ({ on: undefined }));
    if (typeof body.on !== "boolean") return c.json({ error: "on must be true or false" }, 400);
    return c.json(setOn(body.on));
  });

  return {
    /** Start the listener on 127.0.0.1, and the home network ones when access is on. */
    start(): Server<T> {
      const local = serve("127.0.0.1");
      syncListeners();
      return local;
    },
    routes,
  };
}

const OUTSIDE = "Looptone answers only on this computer and on your home network.";
const WRONG_CODE =
  "That code didn't match. It changes after a few wrong tries, so check your computer for the current one.";

const seeOther = (location: string, headers: Record<string, string> = {}) =>
  new Response(null, { status: 303, headers: { location, ...headers } });

const refuse = (status: number, text: string) =>
  new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

/** The page a new device sees: one field for the code that Looptone shows on the computer. */
function pairPage(status: number, error = ""): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0F0C0C">
<title>Connect to Looptone</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    background: #0F0C0C; color: #fff; font: 16px/1.5 system-ui, sans-serif; }
  main { width: 100%; max-width: 360px; display: flex; flex-direction: column; gap: 16px; }
  h1 { margin: 0; font-size: 26px; line-height: 1.2; }
  p { margin: 0; color: #B5ADAD; }
  label { font-weight: 700; }
  input { width: 100%; height: 56px; padding: 0 16px; border: 2px solid #2C2525;
    border-radius: 12px; background: #231D1D; color: #fff; font-size: 24px;
    letter-spacing: 0.2em; font-variant-numeric: tabular-nums; }
  input:focus { outline: none; border-color: #FF4E6B; }
  button { height: 52px; border: 0; border-radius: 999px; background: #FF4E6B; color: #000;
    font-size: 16px; font-weight: 700; }
  .error { color: #FF4E6B; }
</style>
</head>
<body>
<main>
  <h1>Connect to Looptone</h1>
  <p>On your computer, open Looptone, then Home network. Enter the code it shows. You only do this once on this device.</p>
  <form id="code-form" method="post" action="/pair">
    <label for="code">Code</label>
    <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required autofocus>
  </form>
  ${error ? `<p class="error" role="alert">${error}</p>` : ""}
  <button type="submit" form="code-form">Connect</button>
</main>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
