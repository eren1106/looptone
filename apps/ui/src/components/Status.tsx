import { HttpError, youtubeUnreachable } from "../api";

/** What to say when YouTube is out of reach: the library still works, and downloads still play. */
export const NO_YOUTUBE =
  "Looptone couldn't reach YouTube. Check your internet connection. Your library still works, and downloaded songs play offline.";

/** Why a search failed, in one line. */
export const searchFailure = (error: unknown): string =>
  error instanceof HttpError && error.status === 429
    ? "YouTube is refusing searches from your network for now. Wait a while, or try another network, such as mobile data."
    : youtubeUnreachable(error)
      ? `Search needs YouTube. ${NO_YOUTUBE}`
      : "Search isn't working. Check that the Looptone server is running.";

export function Loading() {
  return (
    <p className="status muted" role="status">
      Loading…
    </p>
  );
}

type LoadErrorProps = {
  what: string;
  /** What the request threw. It tells YouTube out of reach from the server not running. */
  error?: unknown;
  onRetry: () => void;
};

/** A failed request: what failed, the likely cause, and a way to try again. */
export function LoadError({ what, error, onRetry }: LoadErrorProps) {
  return (
    <div className="status" role="alert">
      <p className="status-title">Couldn't load {what}.</p>
      <p className="muted">
        {youtubeUnreachable(error)
          ? NO_YOUTUBE
          : "Check that the Looptone server is running, then try again."}
      </p>
      <button type="button" className="ghost-btn" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
