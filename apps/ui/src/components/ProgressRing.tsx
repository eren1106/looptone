/** A ring that fills as work goes, such as a download. Dashed while the work waits for its turn. */
export function ProgressRing({ percent, waiting = false }: { percent: number; waiting?: boolean }) {
  const r = 8;
  const length = 2 * Math.PI * r;
  return (
    <svg className="dl-ring" viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
      <circle className={waiting ? "dl-ring-wait" : "dl-ring-track"} cx="12" cy="12" r={r} />
      {!waiting && (
        <circle
          className="dl-ring-fill"
          cx="12"
          cy="12"
          r={r}
          strokeDasharray={`${(Math.max(4, percent) / 100) * length} ${length}`}
          transform="rotate(-90 12 12)"
        />
      )}
    </svg>
  );
}
