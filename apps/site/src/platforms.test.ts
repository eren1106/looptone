import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { describeRelease, detectPlatform, findAsset, PLATFORMS } from "./platforms";

const workflow = readFileSync(
  new URL("../../../.github/workflows/release.yml", import.meta.url),
  "utf8",
);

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

test("each direct download names a file the release workflow uploads", () => {
  const files = PLATFORMS.flatMap(
    (p) => p.href.match(/\/releases\/latest\/download\/(.+)$/)?.[1] ?? [],
  );
  expect(files).toContain("Looptone-Setup.exe");
  for (const file of files) expect(workflow).toContain(`artifacts/${file}`);
});

test("findAsset picks the signed APK from the newest release", () => {
  const apk = PLATFORMS.find((p) => p.id === "android")?.asset;
  if (!apk) throw new Error("the Android card has no asset pattern");
  const file = (name: string) => ({ name, browser_download_url: `https://example.com/${name}` });
  const release = {
    assets: [
      file("Looptone-Setup.exe"),
      file("Looptone-0.2.0-debug.apk"),
      file("Looptone-0.2.0.apk"),
    ],
  };
  expect(findAsset(release, apk)).toBe("https://example.com/Looptone-0.2.0.apk");
  // A debug or unsigned APK installs badly over the real app, so the button keeps the releases page.
  expect(findAsset({ assets: [file("Looptone-0.2.0-unsigned.apk")] }, apk)).toBeNull();
  expect(findAsset({}, apk)).toBeNull();
});

test("describeRelease gives the version without its v, and nothing for a half answer", () => {
  const url = "https://example.com/v0.2.0";
  const release = { tag_name: "v0.2.0", published_at: "2026-12-05T12:00:00Z", html_url: url };
  expect(describeRelease(release)).toEqual({ version: "0.2.0", date: "December 5, 2026", url });
  expect(describeRelease({ ...release, tag_name: "nightly" })).toBeNull();
  expect(describeRelease({ message: "API rate limit exceeded" } as object)).toBeNull();
});

test("the release workflow builds the APK the Android button looks for", () => {
  expect(workflow).toContain("uses: ./.github/workflows/android.yml");
  expect(workflow).toMatch(/needs: \[build, android, ios\]/);
});
