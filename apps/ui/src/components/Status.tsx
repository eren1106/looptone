export function Loading() {
  return (
    <p className="status muted" role="status">
      Loading…
    </p>
  );
}

/** A failed request: what failed, the likely cause, and a way to try again. */
export function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div className="status" role="alert">
      <p className="status-title">Couldn't load {what}.</p>
      <p className="muted">Check that the Looptone server is running, then try again.</p>
      <button type="button" className="ghost-btn" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
