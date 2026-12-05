import type { LocalLibrary } from "@looptone/core";
import { formatAgo, songCount } from "../format";

/** How scanning the music folders goes, in one line, or "" before the first scan. */
export function scanText(local: Pick<LocalLibrary, "scanning" | "lastScan">, now: number): string {
  if (local.scanning) return `Scanning… ${songCount(local.scanning.found)} found so far`;
  const last = local.lastScan;
  if (!last) return "";
  const changes = [
    last.added > 0 ? `${last.added} new` : "",
    last.removed > 0 ? `${last.removed} gone` : "",
  ];
  const when = formatAgo(last.finishedAt, now);
  return [
    `Scanned ${when === "Just now" ? "just now" : when.toLowerCase()}`,
    songCount(last.songs),
    ...changes,
  ]
    .filter(Boolean)
    .join(" · ");
}
