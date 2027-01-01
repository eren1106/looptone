// On a phone, Now Playing is a sheet over the screens: it slides up, follows a finger down, and slides
// away to close (nowPlaying.css). On a wider screen it opens and closes at once.
import { type TouchEvent, useRef } from "react";

const PHONE = "(max-width: 900px)";

/** The sheet covers the whole screen, the phone's clock too. */
export const isSheet = () => window.matchMedia(PHONE).matches;
/** It slides, which the phone's own setting can turn off. */
export const slides = () =>
  window.matchMedia(`${PHONE} and (prefers-reduced-motion: no-preference)`).matches;

/** A finger that moves this far drags. Less is a tap. */
const DRAG_PX = 8;
/** Let go this far down the screen, the sheet closes. */
const CLOSE_PART = 0.25;
/** Or sooner, when the finger leaves it this quick, in px a millisecond. */
const QUICK = 0.5;
/** How quick it is, over the last moment before it leaves. */
const MOMENT_MS = 50;

type Spot = { y: number; at: number };
/** `last` and `before`: where the finger was, a moment apart. */
type Drag = { x: number; y: number; moving: boolean; before: Spot; last: Spot };

/** What a sheet listens to, so that a swipe down pulls it along and calls `close`. */
export function useSheetDrag(close: () => void) {
  const drag = useRef<Drag | null>(null);
  const shellOf = (e: TouchEvent<HTMLElement>) => e.currentTarget.closest<HTMLElement>(".shell");

  const letGo = (e: TouchEvent<HTMLElement>, cancelled: boolean) => {
    const { current: was } = drag;
    drag.current = null;
    if (!was?.moving) return;
    shellOf(e)?.removeAttribute("data-dragging");
    const y = e.changedTouches[0]?.clientY ?? was.y;
    const quick = (y - was.before.y) / Math.max(1, e.timeStamp - was.before.at) > QUICK;
    if (!cancelled && (y - was.y > window.innerHeight * CLOSE_PART || quick)) close();
  };

  return {
    onTouchStart: (e: TouchEvent<HTMLElement>) => {
      const finger = e.touches[0];
      const scrolled = e.currentTarget.querySelector(".np-body")?.scrollTop ?? 0;
      const free = isSheet() && e.touches.length === 1 && scrolled <= 0;
      // A list that is open over the sheet scrolls by itself.
      const onList = e.target instanceof Element && e.target.closest("[role=listbox]") !== null;
      drag.current = null;
      if (!finger || !free || onList) return;
      const spot = { y: finger.clientY, at: e.timeStamp };
      drag.current = { x: finger.clientX, y: spot.y, moving: false, before: spot, last: spot };
    },
    onTouchMove: (e: TouchEvent<HTMLElement>) => {
      const { current: now } = drag;
      const finger = e.touches[0];
      if (!now || !finger) return;
      if (e.timeStamp - now.last.at >= MOMENT_MS) {
        now.before = now.last;
        now.last = { y: finger.clientY, at: e.timeStamp };
      }
      const down = finger.clientY - now.y;
      if (!now.moving) {
        const aside = Math.abs(finger.clientX - now.x);
        if (Math.max(Math.abs(down), aside) < DRAG_PX) return;
        if (down < aside) {
          drag.current = null;
          return;
        }
        // From here on, so that the sheet doesn't jump.
        now.y = finger.clientY;
        now.moving = true;
        shellOf(e)?.setAttribute("data-dragging", "");
      }
      shellOf(e)?.style.setProperty("--np-down", `${Math.max(0, finger.clientY - now.y)}px`);
    },
    onTouchEnd: (e: TouchEvent<HTMLElement>) => letGo(e, false),
    onTouchCancel: (e: TouchEvent<HTMLElement>) => letGo(e, true),
  };
}
