import { type CSSProperties, useState } from "react";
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

/** The song's position, its length, and the bar between them. The seek happens on release. */
export function SeekBar({ active, positionMs, durationMs, onSeek }: Props) {
  /** Where the user is dragging the bar. */
  const [dragMs, setDragMs] = useState<number | null>(null);
  const shownMs = dragMs ?? positionMs;
  const seek = () => {
    if (dragMs === null) return;
    onSeek(dragMs);
    setDragMs(null);
  };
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
        onChange={(e) => setDragMs(Number(e.target.value))}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerUp={seek}
        onKeyUp={seek}
        onBlur={seek}
      />
      <span className="time">{active ? formatDuration(durationMs) : ""}</span>
    </div>
  );
}
