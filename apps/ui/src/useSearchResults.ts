import type { SearchResults } from "@looptone/core";
import { useEffect, useState } from "react";
import { search } from "./api";

const DEBOUNCE_MS = 250;

export type Results = { query: string; data: SearchResults };

/**
 * Debounced search. Keeps the last results on screen while the next ones load. `error` is what the
 * search for this query threw, or null.
 */
export function useSearchResults(query: string): { results: Results | null; error: unknown } {
  const [results, setResults] = useState<Results | null>(null);
  const [failure, setFailure] = useState<{ query: string; error: unknown } | null>(null);
  useEffect(() => {
    if (!query) return;
    let live = true;
    const timer = setTimeout(() => {
      search(query).then(
        (data) => {
          if (!live) return;
          setResults({ query, data });
          setFailure(null);
        },
        (error: unknown) => {
          if (live) setFailure({ query, error: error ?? "failed" });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);
  return { results, error: failure?.query === query ? failure.error : null };
}
