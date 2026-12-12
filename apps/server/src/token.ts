// On a phone any app can connect to 127.0.0.1, so the Android app starts the server with a secret
// key (LOOPTONE_TOKEN) and refuses requests that don't carry it. The app opens the page once at
// /?token=<key>; the server answers with a cookie and sends the page on without the key in its
// address, and from then on every request of that page carries the cookie. Without a key, as on
// desktop, every request passes.
import type { MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";

export const TOKEN_COOKIE = "looptone_token";

/** Equal strings take the same time to compare, so the key can't be guessed a letter at a time. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function requireToken(token: string | undefined): MiddlewareHandler {
  return async (c, next) => {
    if (!token) return next();
    if (same(getCookie(c, TOKEN_COOKIE) ?? "", token)) return next();
    const url = new URL(c.req.url);
    const given = url.searchParams.get("token");
    if (c.req.method === "GET" && given !== null && same(given, token)) {
      setCookie(c, TOKEN_COOKIE, token, { path: "/", httpOnly: true, sameSite: "Strict" });
      url.searchParams.delete("token");
      return c.redirect(`${url.pathname}${url.search}`, 302);
    }
    return c.text("This Looptone server only answers its own app.", 403);
  };
}
