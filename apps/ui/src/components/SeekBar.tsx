import { type CSSProperties, useEffect, useState } from "react";
import { formatDuration, formatTime } from "../format";

/** A slider's white part, from 0 to 1. */
export const sliderFill = (part: number): CSSProperties =>
  ({ "--fill": `${Math.min(100, part * 100)}%` }) as CSSProperties;

type Props = {
  /** There is a song: without one the times are blank and the bar does nothing. */
  active: boolean;
  positionMs: number;
  /** 0 when the length is not known yet. */
  durationMs: number;
  onSeek: (positionMs: number) => void;
};

/**
 * Where the user put the bar. After release it stays until the song reports that spot, so the bar
 * never flashes the old time while the jump happens (longer in the mini window, which hears the
 * position from the main window).
 */
type Drag = { ms: number; released: boolean };

/** How close the song's position must come to the released spot to take over the bar again. */
const ARRIVED_MS = 1000;
/** A jump that never shows up (a failed seek) stops holding the bar after this long. */
const GIVE_UP_MS = 3000;

/** The song's position, its length, and the bar between them. The seek happens on release. */
export function SeekBar({ active, positionMs, durationMs, onSeek }: Props) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const shownMs = drag?.ms ?? positionMs;
  const seek = () => {
    if (!drag || drag.released) return;
    onSeek(drag.ms);
    setDrag({ ms: drag.ms, released: true });
  };
  useEffect(() => {
    if (drag?.released && Math.abs(positionMs - drag.ms) < ARRIVED_MS) setDrag(null);
  }, [drag, positionMs]);
  useEffect(() => {
    if (!drag?.released) return;
    const giveUp = setTimeout(() => setDrag(null), GIVE_UP_MS);
    return () => clearTimeout(giveUp);
  }, [drag]);
  return (
    <div className="progress">
      <span className="time time-now">{active ? formatTime(shownMs) : ""}</span>
      <input
        type="range"
        className="slider"
        aria-label="Song position"
        aria-valuetext={`${formatTime(shownMs)} of ${formatDuration(durationMs) || "unknown"}`}
        min={0}
        max={durationMs || 1}
        step={1000}
        value={Math.min(shownMs, durationMs)}
        disabled={!active || !durationMs}
        style={sliderFill(durationMs ? shownMs / durationMs : 0)}
        onChange={(e) => setDrag({ ms: Number(e.target.value), released: false })}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerUp={seek}
        onKeyUp={seek}
        onBlur={seek}
      />
      <span className="time">{active ? formatDuration(durationMs) : ""}</span>
    </div>
  );
}
