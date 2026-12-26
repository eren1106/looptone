const SLUG = "eren1106/looptone";
export const REPO = `https://github.com/${SLUG}`;
const RELEASES = `${REPO}/releases`;
/** A file in the newest published release. The release workflow gives each installer this fixed name. */
const latestDownload = (file: string) => `${RELEASES}/latest/download/${file}`;

export type PlatformId = "windows" | "mac" | "android" | "source";

export type Platform = {
  id: PlatformId;
  name: string;
  note: string;
  /** Built and tried on that platform. A platform that isn't shows "Coming soon". */
  ready: boolean;
  /** Where the button goes. For a platform with `asset`, the fallback until the lookup answers. */
  href: string;
  action: string;
  /** Matches this platform's file in the newest release, for a file whose name changes with the version. */
  asset?: RegExp;
};

export const PLATFORMS: Platform[] = [
  {
    id: "windows",
    name: "Windows",
    note: "Windows 10 and 11. One installer, nothing else to set up.",
    ready: true,
    href: latestDownload("Looptone-Setup.exe"),
    action: "Download .exe",
  },
  {
    id: "mac",
    name: "macOS",
    note: "For Macs with Apple silicon (M1 and later).",
    ready: true,
    href: latestDownload("Looptone.dmg"),
    action: "Download .dmg",
  },
  {
    id: "android",
    name: "Android",
    note: "For arm64 phones. Your phone asks once before it installs an app from your browser.",
    ready: true,
    href: RELEASES,
    action: "Download .apk",
    asset: /^Looptone-[\d.]+\.apk$/,
  },
  {
    id: "source",
    name: "From source",
    note: "Linux, or any computer with Bun and Rust. It opens in your browser.",
    ready: true,
    href: `${REPO}#run-it`,
    action: "Read the steps",
  },
];

export const SOURCE_STEPS = [
  `git clone ${REPO}`,
  "cd looptone && bun install",
  "bun run --cwd apps/ui build",
  "bun run --cwd apps/native/server start",
].join("\n");

/** GitHub's API for the newest published release. Drafts don't count. */
export const LATEST_RELEASE_API = `https://api.github.com/repos/${SLUG}/releases/latest`;

/** The part of the API's answer the site reads. */
type Release = { assets?: { name: string; browser_download_url: string }[] };

/** The download URL of the file in a release whose name matches, or null when it has none. */
export function findAsset(release: Release, pattern: RegExp): string | null {
  return release.assets?.find((a) => pattern.test(a.name))?.browser_download_url ?? null;
}

/** The platform a visitor's browser runs on, from its user agent. Null when there is no build for it. */
export function detectPlatform(userAgent: string): PlatformId | null {
  if (/Android/i.test(userAgent)) return "android";
  if (/iPhone|iPad|iPod/i.test(userAgent)) return null;
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "mac";
  if (/Linux|CrOS/i.test(userAgent)) return "source";
  return null;
}
