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
