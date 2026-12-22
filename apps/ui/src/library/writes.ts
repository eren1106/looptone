export type Settled<T> =
  | { ok: true; value: T; last: boolean }
  | { ok: false; error: unknown; last: boolean };

export type Writes = ReturnType<typeof createWrites>;

/**
 * Runs the writes for each key one after another, so that two edits of one thing (a like then an
 * unlike, two moves in one playlist) reach the server in the order the user made them.
 * `last` says whether no later write for the key was waiting when this one settled: only then is
 * the server's answer the state the screen should show.
 */
export function createWrites() {
  const tails = new Map<string, Promise<unknown>>();
  const waiting = new Map<string, number>();
  /** Writes started so far, and what to call once none is on its way. */
  let started = 0;
  let onTheirWay = 0;
  const whenQuiet: (() => void)[] = [];

  /** Take a turn in the key's line for a read, which changes nothing on the server. */
  function read<T>(key: string, job: () => Promise<T>): Promise<Settled<T>> {
    waiting.set(key, (waiting.get(key) ?? 0) + 1);
    const settled = (tails.get(key) ?? Promise.resolve())
      .then(job)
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

  function run<T>(key: string, write: () => Promise<T>): Promise<Settled<T>> {
    started++;
    onTheirWay++;
    const settled = read(key, write);
    void settled.then(() => {
      if (--onTheirWay > 0) return;
      for (const go of whenQuiet.splice(0)) go();
    });
    return settled;
  }

  /**
   * Read everything the writes can change. An answer that a write overtook is read again: it can be
   * from before the write, and showing it would undo the user's edit on screen.
   */
  async function readAll<T>(job: () => Promise<T>): Promise<T> {
    for (;;) {
      if (onTheirWay > 0) await new Promise<void>((resolve) => whenQuiet.push(resolve));
      const at = started;
      const answer = await job();
      if (started === at) return answer;
    }
  }

  return { run, read, readAll };
}
