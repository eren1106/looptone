import type { ClientMessage, ServerMessage } from "@looptone/core";
import { useCallback, useEffect, useRef, useState } from "react";

type Options = {
  /** Sent first on every connection. Null keeps the device out of the room. */
  hello: Extract<ClientMessage, { type: "hello" }> | null;
  onMessage: (message: ServerMessage) => void;
  /** Right after hello, also after a reconnect: send what the room should know. */
  onOpen?: (send: (message: ClientMessage) => void) => void;
};

const RETRY_MS = [1000, 2000, 5000];

/**
 * The device's place in the server's room at /ws. Reconnects when the server restarts or the
 * Wi-Fi drops. `connected` is false until the hello went out.
 */
export function useRoom({ hello, onMessage, onOpen }: Options) {
  const latest = useRef({ onMessage, onOpen });
  useEffect(() => {
    latest.current = { onMessage, onOpen };
  });
  const socket = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);

  const role = hello?.role;
  const name = hello?.name;
  useEffect(() => {
    if (!role || name === undefined) return;
    let closed = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      const scheme = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${scheme}//${location.host}/ws`);
      socket.current = ws;
      const send = (message: ClientMessage) => ws.send(JSON.stringify(message));
      ws.onopen = () => {
        tries = 0;
        send({ type: "hello", role, name });
        latest.current.onOpen?.(send);
        setConnected(true);
      };
      // The server is this app's own: what it sends needs no checking.
      ws.onmessage = (e: MessageEvent<string>) =>
        latest.current.onMessage(JSON.parse(e.data) as ServerMessage);
      ws.onclose = () => {
        if (socket.current === ws) socket.current = null;
        setConnected(false);
        if (closed) return;
        timer = setTimeout(connect, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      socket.current?.close();
      socket.current = null;
    };
  }, [role, name]);

  const send = useCallback((message: ClientMessage) => {
    const ws = socket.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }, []);

  return { connected, send };
}
