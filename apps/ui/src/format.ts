import type { Track } from "@looptone/core";

/** "3:48", or "1:02:03" from one hour up. */
export function formatTime(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** A song's length. 0 means unknown and shows as nothing. */
export const formatDuration = (ms: number): string => (ms > 0 ? formatTime(ms) : "");

export const artistNames = (track: Track): string => track.artists.map((a) => a.name).join(", ");

/** The Home greeting for an hour of the day, 0 to 23. */
export function greeting(hour: number): string {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}

export const songCount = (n: number): string => (n === 1 ? "1 song" : `${n} songs`);

/** A playlist's length: "41 min", "1 hr 5 min". Nothing when no song length is known. */
export function formatLength(ms: number): string {
  if (!(ms > 0)) return "";
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${minutes} min`;
  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}

const DAY_MS = 86_400_000;
const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;

/** When something was added, the way people say it: "Just now", "Yesterday", "3 weeks ago". */
export function formatAgo(then: number, now: number): string {
  if (now - then < 5 * 60_000) return "Just now";
  const startOfDay = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(now) - startOfDay(then)) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 56) return plural(Math.floor(days / 7), "week");
  if (days < 365) return plural(Math.floor(days / 30), "month");
  return plural(Math.floor(days / 365), "year");
}

/** A file size, such as "820 KB" or "48 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1000 * 1000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  if (bytes < 1000 * 1000 * 1000) return `${Math.round(bytes / (1000 * 1000))} MB`;
  return `${(bytes / (1000 * 1000 * 1000)).toFixed(1)} GB`;
}
