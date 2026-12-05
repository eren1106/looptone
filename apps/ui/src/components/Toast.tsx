import { useCallback, useEffect, useState } from "react";
import type { Notify } from "../player/usePlayer";

type Message = { id: number; text: string; tone: "info" | "error" };

const SHOW_MS = { info: 2200, error: 5000 };

/** One short message at a time. A new one replaces the last. */
export function useToast(): [Message | null, Notify] {
  const [message, setMessage] = useState<Message | null>(null);
  const notify = useCallback<Notify>((text, tone = "info") => {
    setMessage((last) => ({ id: (last?.id ?? 0) + 1, text, tone }));
  }, []);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), SHOW_MS[message.tone]);
    return () => clearTimeout(timer);
  }, [message]);
  return [message, notify];
}

export function Toast({ message }: { message: Message | null }) {
  return (
    <div className="toast-region" role="status">
      {message && (
        <div key={message.id} className={`toast toast-${message.tone}`}>
          {message.text}
        </div>
      )}
    </div>
  );
}
