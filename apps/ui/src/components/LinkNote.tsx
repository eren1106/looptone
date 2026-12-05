import { LINK_PROBLEMS, type LinkProblem } from "@looptone/core";
import { InfoIcon } from "./Icons";

/** Problems that may pass: the note offers to try again. */
const PASSING: readonly LinkProblem[] = ["youtube", "offline"];

/** Why a pasted link cannot be used, and what to do about it. */
export function LinkNote({ problem, onRetry }: { problem: LinkProblem; onRetry?: () => void }) {
  const { why, fix } = LINK_PROBLEMS[problem];
  return (
    <div className="link-note" role="status">
      <InfoIcon size={24} />
      <span className="link-note-text">
        <span className="link-note-why">{why}</span>
        <span className="muted">{fix}</span>
        {onRetry && PASSING.includes(problem) && (
          <button type="button" className="ghost-btn" onClick={onRetry}>
            Try again
          </button>
        )}
      </span>
    </div>
  );
}
