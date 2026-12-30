import { type RefObject, useEffect } from "react";

/** How near an edge of the panel a dragged row must be to scroll it, in px. */
const EDGE = 64;
/** Pixels per step at the edge itself or past it. Slower further in. */
const FASTEST = 16;
const STEP_MS = 16;

type Span = { top: number; bottom: number };

/** How far to scroll now, with the pointer at `y`. Stops once the end of the list is in view. */
export function dragStep(y: number, panel: Span, list: Span): number {
  const speed = (depth: number) => Math.ceil(Math.min(depth / EDGE, 1) * FASTEST);
  const above = panel.top + EDGE - y;
  if (above > 0) return list.top < panel.top + EDGE ? -speed(above) : 0;
  const below = y - (panel.bottom - EDGE);
  return below > 0 && list.bottom > panel.bottom - EDGE ? speed(below) : 0;
}

/** While a row of `list` is dragged near the top or the bottom of its panel, scroll that way. */
export function useDragScroll(list: RefObject<HTMLElement | null>, dragging: boolean): void {
  useEffect(() => {
    const panel = list.current?.closest<HTMLElement>(".scroll");
    if (!dragging || !panel) return;
    let y: number | null = null;
    // On the document: the pointer may be past the panel's edge.
    const onDragOver = (e: DragEvent) => {
      y = e.clientY;
    };
    document.addEventListener("dragover", onDragOver);
    const timer = window.setInterval(() => {
      if (y === null || !list.current) return;
      panel.scrollTop += dragStep(
        y,
        panel.getBoundingClientRect(),
        list.current.getBoundingClientRect(),
      );
    }, STEP_MS);
    return () => {
      document.removeEventListener("dragover", onDragOver);
      window.clearInterval(timer);
    };
  }, [list, dragging]);
}
