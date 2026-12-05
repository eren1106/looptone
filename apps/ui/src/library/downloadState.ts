import {
  type Download,
  type DownloadStatus,
  isLocalId,
  type Track,
  type TrackId,
} from "@looptone/core";

/** True while a download waits or runs: the UI then asks the server how it goes, once a second. */
export const anyActive = (list: readonly Download[]): boolean =>
  list.some((d) => d.status.state === "queued" || d.status.state === "downloading");

/**
 * The list as it will be once the server has queued `tracks`, to show at once: new songs go first,
 * failed ones are queued again, the rest stay as they are. Local files are never downloaded.
 */
export function queueLocally(
  list: readonly Download[],
  tracks: readonly Track[],
  now: number,
): Download[] {
  const byId = new Map(list.map((d) => [d.track.id, d]));
  const fresh: Download[] = [];
  for (const track of tracks) {
    if (isLocalId(track.id)) continue;
    const known = byId.get(track.id);
    if (known && known.status.state !== "failed") continue;
    byId.delete(track.id);
    fresh.push({ track, requestedAt: now, status: { state: "queued" } });
  }
  const kept = list.filter((d) => byId.has(d.track.id));
  return [...fresh.reverse(), ...kept];
}

/** How a list of songs stands for its Download button. Local files need no download and do not count. */
export type ListDownload = {
  state: "none" | "partial" | "active" | "done";
  /** YouTube songs downloaded, of `total`. */
  done: number;
  total: number;
  /** YouTube songs waiting to download or downloading now. */
  active: number;
  /** The songs that a press of Download would queue: not downloaded and not on their way. */
  missing: Track[];
};

export function listDownload(
  tracks: readonly Track[],
  statusOf: (id: TrackId) => DownloadStatus | null,
): ListDownload {
  let done = 0;
  let total = 0;
  let active = 0;
  const missing: Track[] = [];
  for (const track of tracks) {
    if (isLocalId(track.id)) continue;
    total++;
    const state = statusOf(track.id)?.state;
    if (state === "done") done++;
    else if (state === "queued" || state === "downloading") active++;
    else missing.push(track);
  }
  const state = active > 0 ? "active" : done === total ? "done" : done > 0 ? "partial" : "none";
  return { state, done, total, active, missing };
}
