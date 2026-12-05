import { useCallback, useEffect, useState } from "react";
import type { Notify, ToastAction } from "../player/usePlayer";

type Message = { id: number; text: string; tone: "info" | "error"; action?: ToastAction };

/** A message with an action stays longer, so there is time to reach the button. */
const SHOW_MS = { info: 2200, error: 5000, action: 5000 };

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** One short message at a time. A new one replaces the last. Ctrl+Z runs an Undo action. */
export function useToast(): [Message | null, Notify, () => void] {
  const [message, setMessage] = useState<Message | null>(null);
  const notify = useCallback<Notify>((text, tone = "info", action) => {
    setMessage((last) => ({ id: (last?.id ?? 0) + 1, text, tone, ...(action ? { action } : {}) }));
  }, []);
  const dismiss = useCallback(() => setMessage(null), []);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(dismiss, SHOW_MS[message.action ? "action" : message.tone]);
    return () => clearTimeout(timer);
  }, [message, dismiss]);
  useEffect(() => {
    const action = message?.action;
    if (action?.label !== "Undo") return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || typing(e.target)) return;
      e.preventDefault();
      dismiss();
      action.run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [message, dismiss]);
  return [message, notify, dismiss];
}

export function Toast({ message, onDismiss }: { message: Message | null; onDismiss: () => void }) {
  return (
    <div className="toast-region" role="status">
      {message && (
        <div key={message.id} className={`toast toast-${message.tone}`}>
          <span>{message.text}</span>
          {message.action && (
            <button
              type="button"
              className="toast-action"
              aria-keyshortcuts={message.action.label === "Undo" ? "Control+Z" : undefined}
              onClick={() => {
                onDismiss();
                message.action?.run();
              }}
            >
              {message.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
