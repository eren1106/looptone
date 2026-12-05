export type Settled<T> =
  | { ok: true; value: T; last: boolean }
  | { ok: false; error: unknown; last: boolean };

/**
 * Runs the writes for each key one after another, so that two edits of one thing (a like then an
 * unlike, two moves in one playlist) reach the server in the order the user made them.
 * `last` says whether no later write for the key was waiting when this one settled: only then is
 * the server's answer the state the screen should show.
 */
export function createWrites() {
  const tails = new Map<string, Promise<unknown>>();
  const waiting = new Map<string, number>();

  function run<T>(key: string, write: () => Promise<T>): Promise<Settled<T>> {
    waiting.set(key, (waiting.get(key) ?? 0) + 1);
    const settled = (tails.get(key) ?? Promise.resolve())
      .then(write)
      .then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      )
      .then((result): Settled<T> => {
        const left = (waiting.get(key) ?? 1) - 1;
        if (left === 0) {
          waiting.delete(key);
          tails.delete(key);
        } else waiting.set(key, left);
        return { ...result, last: left === 0 };
      });
    tails.set(key, settled);
    return settled;
  }

  return { run };
}
