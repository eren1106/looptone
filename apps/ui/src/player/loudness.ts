import { type Track, videoIdOf } from "@looptone/core";

const loudness = new Map<string, Promise<number | null>>();

/** YouTube's loudness for a song. Null for local files, and when the server can't tell. */
export function loudnessOf(track: Track): Promise<number | null> {
  const id = videoIdOf(track.id);
  if (!id) return Promise.resolve(null);
  const known = loudness.get(id);
  if (known) return known;
  const job = fetch(`/api/loudness/${id}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((body: { loudnessDb?: unknown } | null) =>
      typeof body?.loudnessDb === "number" ? body.loudnessDb : null,
    )
    .catch(() => null);
  loudness.set(id, job);
  // Unknown may mean offline: ask again next time.
  job.then((db) => db === null && loudness.delete(id));
  return job;
}
