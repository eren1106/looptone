import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { inDesktopApp } from "../platform";
import { obey, usePlayback } from "../player/playback";
import type { Notify, Player } from "../player/usePlayer";
import { MiniPlayer } from "./MiniPlayer";

// Not in TypeScript's DOM types yet.
declare global {
  interface Window {
    /** Chromium's Document Picture-in-Picture: a small always-on-top window the page draws into. */
    documentPictureInPicture?: {
      requestWindow: (options?: { width?: number; height?: number }) => Promise<Window>;
    };
  }
}

/** What the player bar's mini player button needs. */
export type MiniPlayerControl = {
  /** A picture-in-picture mini player is open. The desktop app's window does not report it. */
  open: boolean;
  toggle: () => void;
};

const PIP_SIZE = { width: 400, height: 136 };

/**
 * The mini player: the desktop app's mini window, or in a browser a picture-in-picture window
 * this page draws into. Null where neither exists, so that the button hides.
 */
export function useMiniPlayer(notify: Notify): {
  control: MiniPlayerControl | null;
  pip: Window | null;
} {
  const [pip, setPip] = useState<Window | null>(null);

  // The mini player closes with the page that draws it.
  useEffect(() => () => pip?.close(), [pip]);

  const toggle = useCallback(() => {
    if (inDesktopApp && window.__TAURI_INTERNALS__) {
      window.__TAURI_INTERNALS__
        .invoke("open_mini_player")
        .catch(() => notify("Couldn't open the mini player.", "error"));
      return;
    }
    if (pip) {
      pip.close();
      return;
    }
    window.documentPictureInPicture?.requestWindow(PIP_SIZE).then(
      (opened) => {
        opened.document.title = "Looptone";
        copyStyles(document, opened.document);
        opened.addEventListener("pagehide", () => setPip(null), { once: true });
        setPip(opened);
      },
      () => notify("Couldn't open the mini player.", "error"),
    );
  }, [pip, notify]);

  const available = inDesktopApp || "documentPictureInPicture" in window;
  return { control: available ? { open: pip !== null, toggle } : null, pip };
}

/** The picture-in-picture window starts blank: give it this page's styles. */
function copyStyles(from: Document, to: Document): void {
  for (const sheet of Array.from(from.styleSheets)) {
    if (sheet.href) {
      const link = to.createElement("link");
      link.rel = "stylesheet";
      link.href = sheet.href;
      to.head.append(link);
      continue;
    }
    const style = to.createElement("style");
    style.textContent = Array.from(sheet.cssRules, (rule) => rule.cssText).join("\n");
    to.head.append(style);
  }
}

/** The mini player drawn into the picture-in-picture window, on this window's player. */
export function MiniPip({ player, target }: { player: Player; target: Window }) {
  const state = usePlayback(player);
  return createPortal(
    <MiniPlayer state={state} send={(command) => obey(player, command)} />,
    target.document.body,
  );
}
