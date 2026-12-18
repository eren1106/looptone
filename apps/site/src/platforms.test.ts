import { expect, test } from "bun:test";
import { detectPlatform } from "./platforms";

test("detectPlatform names the build for each kind of computer and phone", () => {
  const agents: [string, ReturnType<typeof detectPlatform>][] = [
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0", "windows"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1", "mac"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile", "android"],
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0", "source"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15", null],
    ["Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15", null],
    ["curl/8.0", null],
  ];
  for (const [agent, platform] of agents) expect(detectPlatform(agent)).toBe(platform);
});
