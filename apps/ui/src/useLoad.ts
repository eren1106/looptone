import { useEffect, useState } from "react";

export type Load<T> =
  | { status: "loading" }
  | { status: "ready"; data: T }
  | { status: "error"; error: unknown };

/** Load data for `key`, and load it again when the key changes or on retry. */
export function useLoad<T>(key: string, load: (key: string) => Promise<T>): [Load<T>, () => void] {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; attempt: number; load: Load<T> } | null>(
    null,
  );
  useEffect(() => {
    let live = true;
    const settle = (value: Load<T>) => {
      if (live) setResult({ key, attempt, load: value });
    };
    load(key).then(
      (data) => settle({ status: "ready", data }),
      (error: unknown) => settle({ status: "error", error }),
    );
    return () => {
      live = false;
    };
  }, [key, load, attempt]);
  const current = result?.key === key && result.attempt === attempt;
  return [current ? result.load : { status: "loading" }, () => setAttempt((n) => n + 1)];
}
