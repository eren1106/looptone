import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useLayer } from "../back";
import { onAndroid } from "../platform";
import { MenuShade } from "./MenuShade";

type Place = { left: number; top?: number; bottom?: number; maxHeight: number };

type Props = {
  /** The button's accessible name. */
  label: string;
  className: string;
  /** What the button shows. */
  icon: ReactNode;
  /** The menu's accessible name. */
  menuLabel: string;
  width: number;
  /** Line the menu up with the button's left edge, or its right edge. */
  align?: "start" | "end";
  /** For a screen that must put focus back on the button later, after a dialog. */
  buttonRef?: RefObject<HTMLButtonElement | null>;
  /** Gets `close`; pass false when the item moves focus somewhere itself. */
  children: (close: (refocus?: boolean) => void) => ReactNode;
};

const GAP = 6;
const EDGE = 8;
/** As much as that, or as what a phone's clock or home bar takes (styles.css). */
const edge = (side: "top" | "bottom") =>
  Math.max(
    EDGE,
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(`--safe-${side}`),
    ) || 0,
  );
/** What the arrow keys move between. Left and Right move a slider. */
const ITEMS = '[role="menuitem"], [role="menuitemcheckbox"], input[type="range"]';

/**
 * A button that opens a small menu of actions. Arrow keys, Home and End move between items,
 * Escape or Tab closes and returns focus to the button, a press outside closes. The menu is
 * placed on the page body, so a scrolling panel never cuts it off and a draggable row never drags
 * it, and opens upwards when there is no room below.
 */
export function Menu(props: Props) {
  const { label, className, icon, menuLabel, width, align = "start", children } = props;
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const ownButton = useRef<HTMLButtonElement>(null);
  const button = props.buttonRef ?? ownButton;
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = (refocus = true) => {
    setOpen(false);
    setPlace(null);
    if (refocus) button.current?.focus();
  };
  useLayer("menu", open && onAndroid, () => close(false));

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    const left = Math.min(
      Math.max(EDGE, align === "end" ? r.right - width : r.left),
      window.innerWidth - width - EDGE,
    );
    const below = window.innerHeight - r.bottom - GAP - edge("bottom");
    const above = r.top - GAP - edge("top");
    const wanted = menu.current?.scrollHeight ?? 0;
    setPlace(
      below >= Math.min(wanted, 320) || below >= above
        ? { left, top: r.bottom + GAP, maxHeight: below }
        : { left, bottom: window.innerHeight - r.top + GAP, maxHeight: above },
    );
  }, [open, align, width, button]);

  // Only once it is placed: until then the menu is hidden, and what is hidden can't take the focus.
  const placed = place !== null;
  useEffect(() => {
    if (placed) menu.current?.querySelector<HTMLElement>(ITEMS)?.focus();
  }, [placed]);

  // `close` only sets state and reads refs, so the listeners need not change with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (!open) return;
    const onPointer = ({ target }: PointerEvent) => {
      if (!(target instanceof Element) || target.closest(".menu-shade")) return;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) close(false);
    };
    // The menu would come off its button. What scrolls beside it, such as the lyrics, may go on.
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && e.target.contains(button.current)) close(false);
    };
    const onResize = () => close(false);
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      items[(i + items.length) % items.length]?.focus();
    };
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (open) close(false);
          else setOpen(true);
        }}
      >
        {icon}
      </button>
      {open &&
        createPortal(
          <>
            <MenuShade onPress={() => close(false)} />
            <div
              ref={menu}
              id={id}
              role="menu"
              aria-label={menuLabel}
              className="menu scroll"
              style={{
                width,
                ...(place ?? { left: 0, top: 0, visibility: "hidden" }),
              }}
              onKeyDown={onKeyDown}
            >
              {children(close)}
            </div>
          </>,
          document.body,
        )}
    </>
  );
}
