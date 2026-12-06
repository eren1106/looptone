import type { SearchResults } from "@looptone/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { queries } from "./queries";

/** A search goes out once typing stops for this long, so each key press does not ask YouTube. */
const DEBOUNCE_MS = 250;

/**
 * Debounced search. Keeps the last results on screen while the next ones load. `fresh` says the
 * results are for `query` itself. `error` is what the search for `query` threw, or null.
 */
export function useSearchResults(query: string): {
  data: SearchResults | undefined;
  fresh: boolean;
  error: unknown;
} {
  const [settled, setSettled] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const result = useQuery({
    ...queries.search(settled),
    enabled: settled !== "",
    placeholderData: keepPreviousData,
  });
  const current = settled === query && !result.isPlaceholderData;
  return {
    data: result.data,
    fresh: current && result.data !== undefined,
    error: current && result.isError ? result.error : null,
  };
}
