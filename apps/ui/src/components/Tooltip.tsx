import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./tooltip.css";

const SHOW_DELAY_MS = 300;
/** Space between the control and the tooltip, and the least space kept from the window's edge. */
const GAP = 10;
const EDGE = 8;

type Place = { left: number; top: number; arrow: number; below: boolean };

/**
 * A tooltip card for a control, shown on mouse hover and keyboard focus. Unlike the browser's own
 * `title`, its content can change while it shows (a percent counting up) without flashing. Touch
 * doesn't show it: a tap is a press. `children` draws the control, given the id to put in its
 * `aria-describedby`.
 */
export function Tooltip({
  content,
  children,
}: {
  content: ReactNode;
  children: (describedBy: string | undefined) => ReactNode;
}) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);

  const show = (delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(true), delay);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
    setPlace(null);
  };

  // Above the control, centred on it but kept inside the window; below when there's no room above.
  // Measured after every render, since new content can change the card's size.
  useLayoutEffect(() => {
    if (!open || !anchor.current || !card.current) return;
    const at = anchor.current.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = card.current;
    const centre = at.left + at.width / 2;
    const left = Math.min(Math.max(EDGE, centre - width / 2), window.innerWidth - EDGE - width);
    const below = at.top - GAP - height < EDGE;
    const top = below ? at.bottom + GAP : at.top - GAP - height;
    const next = { left, top, arrow: centre - left, below };
    setPlace((now) =>
      now &&
      now.left === next.left &&
      now.top === next.top &&
      now.arrow === next.arrow &&
      now.below === next.below
        ? now
        : next,
    );
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it hears its control's hover and focus.
    <span
      ref={anchor}
      className="tooltip-anchor"
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") show(SHOW_DELAY_MS);
      }}
      onPointerLeave={hide}
      onFocus={(e) => {
        if (e.target.matches(":focus-visible")) show(0);
      }}
      onBlur={hide}
    >
      {children(open ? id : undefined)}
      {open &&
        createPortal(
          <div
            ref={card}
            id={id}
            role="tooltip"
            className={`tooltip${place ? " tooltip-shown" : ""}${place?.below ? " tooltip-below" : ""}`}
            style={place ? { left: place.left, top: place.top } : undefined}
          >
            {content}
            <span className="tooltip-arrow" style={place ? { left: place.arrow } : undefined} />
          </div>,
          document.body,
        )}
    </span>
  );
}

/** A tooltip's bar for work under way: a percent from 0 to 100. */
export function TooltipProgress({ percent }: { percent: number }) {
  return (
    <span className="tooltip-bar">
      <span style={{ width: `${percent}%` }} />
    </span>
  );
}
