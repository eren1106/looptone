export const REPO = "https://github.com/eren1106/looptone";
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
  href: string;
  action: string;
};

export const PLATFORMS: Platform[] = [
  {
    id: "windows",
    name: "Windows",
    note: "Windows 10 and 11. One installer, with yt-dlp inside.",
    ready: true,
    href: latestDownload("Looptone-Setup.exe"),
    action: "Download .exe",
  },
  {
    id: "mac",
    name: "macOS",
    note: "For Macs with Apple silicon (M1 and later).",
    ready: false,
    href: RELEASES,
    action: "Watch releases",
  },
  {
    id: "android",
    name: "Android",
    note: "In the works. Watch the releases to get it first.",
    ready: false,
    href: RELEASES,
    action: "Watch releases",
  },
  {
    id: "source",
    name: "From source",
    note: "Linux, or any computer with Bun. It opens in your browser.",
    ready: true,
    href: `${REPO}#run-it`,
    action: "Read the steps",
  },
];

export const SOURCE_STEPS = [
  `git clone ${REPO}`,
  "cd looptone && bun install",
  "bun run --cwd apps/ui build",
  "bun run --cwd apps/server start",
].join("\n");

/** The platform a visitor's browser runs on, from its user agent. Null when there is no build for it. */
export function detectPlatform(userAgent: string): PlatformId | null {
  if (/Android/i.test(userAgent)) return "android";
  if (/iPhone|iPad|iPod/i.test(userAgent)) return null;
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "mac";
  if (/Linux|CrOS/i.test(userAgent)) return "source";
  return null;
}
