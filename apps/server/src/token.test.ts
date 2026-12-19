import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { requireToken, TOKEN_COOKIE } from "./token";

function appWith(token: string | undefined) {
  const app = new Hono();
  app.use(requireToken(token));
  app.get("/api/ping", (c) => c.text("pong"));
  app.get("/", (c) => c.text("page"));
  return app;
}

describe("requireToken", () => {
  test("without a key every request passes, as on desktop", async () => {
    expect(await (await appWith(undefined).request("/api/ping")).text()).toBe("pong");
  });

  test("with a key, a request without it is refused", async () => {
    const app = appWith("mock-key");
    expect((await app.request("/api/ping")).status).toBe(403);
    expect((await app.request("/api/ping?token=wrong")).status).toBe(403);
    const wrongCookie = { headers: { cookie: `${TOKEN_COOKIE}=wrong` } };
    expect((await app.request("/api/ping", wrongCookie)).status).toBe(403);
  });

  test("the key in the address sets the cookie and leaves the address", async () => {
    const res = await appWith("mock-key").request("/?token=mock-key&tab=home");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/?tab=home");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${TOKEN_COOKIE}=mock-key`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
  });

  test("the cookie lets every later request through", async () => {
    const res = await appWith("mock-key").request("/api/ping", {
      headers: { cookie: `${TOKEN_COOKIE}=mock-key` },
    });
    expect(await res.text()).toBe("pong");
  });
});
