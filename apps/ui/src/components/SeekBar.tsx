import { type CSSProperties, type TouchEvent, useEffect, useState } from "react";
import { formatDuration, formatTime } from "../format";

/** A slider's white part, from 0 to 1. */
export const sliderFill = (part: number): CSSProperties =>
  ({ "--fill": `${Math.min(100, part * 100)}%` }) as CSSProperties;

type Props = {
  /** The song's id. Without a song the times are blank and the bar does nothing. */
  song: string | null;
  positionMs: number;
  /** 0 when the length is not known yet. */
  durationMs: number;
  onSeek: (positionMs: number) => void;
};

/**
 * Where the user put the bar. After release it stays until the song reports that spot, so the bar
 * never flashes the old time while the jump happens (longer in the mini window, which hears the
 * position from the main window). Another song starts with the bar free.
 */
type Drag = { song: string | null; ms: number; released: boolean };

/** How close the song's position must come to the released spot to take over the bar again. */
const ARRIVED_MS = 1000;
/** A jump that never shows up (a failed seek) stops holding the bar after this long. */
const GIVE_UP_MS = 3000;

/** The bar's handle (styles.css), and how near its middle a finger has hold of it. */
const HANDLE_PX = 12;
const HOLD_PX = 16;

/** The song's position, its length, and the bar between them. The seek happens on release. */
export function SeekBar({ song, positionMs, durationMs, onSeek }: Props) {
  const active = song !== null;
  const [held, setDrag] = useState<Drag | null>(null);
  const drag = held?.song === song ? held : null;
  const shownMs = drag?.ms ?? positionMs;
  const seek = () => {
    if (!drag || drag.released) return;
    onSeek(drag.ms);
    setDrag({ ...drag, released: true });
  };
  // An iPhone moves a slider only by its handle, which is small to hit. So wherever the finger comes
  // down, the handle is there before iOS looks for it.
  const bringHandle = (e: TouchEvent<HTMLInputElement>) => {
    const bar = e.currentTarget;
    const finger = e.touches[0];
    if (!finger || bar.disabled) return;
    const { left, width } = bar.getBoundingClientRect();
    const room = width - HANDLE_PX;
    const at = finger.clientX - left - HANDLE_PX / 2;
    const max = Number(bar.max);
    if (Math.abs(at - (Number(bar.value) / max) * room) <= HOLD_PX) return;
    bar.value = String(Math.min(1, Math.max(0, at / room)) * max);
    bar.getBoundingClientRect(); // Moves the handle now, and not with the next frame.
    setDrag({ song, ms: Number(bar.value), released: false });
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
        // Not onChange: an iPhone also sends a change after the finger has left, moved or not, and the
        // bar would be held again with nothing to release it.
        onInput={(e) => setDrag({ song, ms: Number(e.currentTarget.value), released: false })}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerUp={seek}
        onTouchStart={bringHandle}
        // A finger's pointerup doesn't always come.
        onTouchEnd={seek}
        onTouchCancel={seek}
        onKeyUp={seek}
        onBlur={seek}
      />
      <span className="time">{active ? formatDuration(durationMs) : ""}</span>
    </div>
  );
}
