import type { ImportPreview } from "@looptone/core";

/** The lines under an import's name: what was swapped, skipped and merged. Each is absent at 0. */
export function importNotes({ swaps, skipped, duplicates }: ImportPreview): {
  swapped?: string;
  skipped?: string;
  duplicates?: string;
} {
  const n = swaps.length;
  return {
    ...(n > 0 && {
      swapped: `We swapped ${n} music ${n === 1 ? "video" : "videos"} for the official audio.`,
    }),
    ...(skipped > 0 && {
      skipped: `${skipped === 1 ? "1 song was" : `${skipped} songs were`} skipped: deleted or blocked.`,
    }),
    ...(duplicates > 0 && {
      duplicates: `${duplicates === 1 ? "1 song was" : `${duplicates} songs were`} in the playlist twice, so we kept one copy.`,
    }),
  };
}
