import type { SearchResults } from "@looptone/core";
import { useEffect, useState } from "react";
import { search } from "./api";

const DEBOUNCE_MS = 250;

export type Results = { query: string; data: SearchResults };

/** Debounced search. Keeps the last results on screen while the next ones load. */
export function useSearchResults(query: string): { results: Results | null; failed: boolean } {
  const [results, setResults] = useState<Results | null>(null);
  const [failedQuery, setFailedQuery] = useState<string | null>(null);
  useEffect(() => {
    if (!query) return;
    let live = true;
    const timer = setTimeout(() => {
      search(query).then(
        (data) => {
          if (!live) return;
          setResults({ query, data });
          setFailedQuery(null);
        },
        () => {
          if (live) setFailedQuery(query);
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);
  return { results, failed: failedQuery === query };
}
