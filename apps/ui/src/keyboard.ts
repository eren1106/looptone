// The keyboard on a phone's screen. It covers the lower part of the page or makes the page shorter,
// and either way the app's tabs ended up on top of it, with little of the screen left above them.

/** The least a keyboard takes from the page. A browser's own toolbar takes less. */
const KEYBOARD_PX = 120;
/** A finger that moves this far scrolls. Less is a tap. */
const DRAG_PX = 10;

/** What brings up the keyboard: a slider or a checkbox doesn't. */
const TEXT_FIELD = "input:is([type='search'], [type='text'], :not([type]))";

/** Keep the app in the part of the screen that the keyboard leaves free (touch.css). */
export function followKeyboard(): void {
  const page = document.documentElement;
  const view = window.visualViewport;
  const field = () => {
    const el = document.activeElement;
    return el instanceof HTMLElement && el.matches(TEXT_FIELD) ? el : null;
  };

  let width = 0;
  let full = 0;
  const look = () => {
    if (!view) return;
    // Turned sideways, the page has another height to compare with.
    if (width !== window.innerWidth) full = 0;
    width = window.innerWidth;
    full = Math.max(full, view.height);
    const up = field() !== null && full - view.height > KEYBOARD_PX;
    if (up) {
      page.style.setProperty("--view-top", `${view.offsetTop}px`);
      page.style.setProperty("--view-height", `${view.height}px`);
    }
    if (up === page.hasAttribute("data-keyboard")) return;
    page.toggleAttribute("data-keyboard", up);
    if (up) field()?.scrollIntoView({ block: "nearest" });
  };
  look();
  view?.addEventListener("resize", look);
  view?.addEventListener("scroll", look);
  document.addEventListener("focusout", () => setTimeout(look));

  // As in other apps, the keyboard goes when the list is scrolled, and with its own Search key.
  let from = 0;
  document.addEventListener("touchstart", (e) => (from = e.touches[0]?.clientY ?? 0), {
    passive: true,
  });
  document.addEventListener(
    "touchmove",
    (e) => {
      const typing = field();
      if (!typing || e.target === typing) return;
      if (Math.abs((e.touches[0]?.clientY ?? from) - from) > DRAG_PX) typing.blur();
    },
    { passive: true },
  );
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && field()?.matches("[type='search']")) field()?.blur();
  });
}
