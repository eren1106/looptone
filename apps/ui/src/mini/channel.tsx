import { useEffect, useRef, useState } from "react";
import type { Player } from "../player/usePlayer";
import {
  type MiniCommand,
  MiniPlayer,
  type MiniState,
  NOTHING_PLAYING,
  obey,
  useMiniState,
} from "./MiniPlayer";

/**
 * The desktop app's mini window is a page of its own, so it reaches the main window's player over
 * this channel. The music plays only in the main window.
 */
const CHANNEL = "looptone-player";

/** Main window → mini window, whenever what the mini player shows changes. */
type StateMessage = { type: "state" } & MiniState;
/** Mini window → main window. "hello" asks for the state at once, as a new mini window opens. */
type MiniMessage = MiniCommand | { type: "hello" };

const MINI_TYPES = new Set<string>(["toggle", "next", "previous", "seek", "hello"]);

const typeOf = (data: unknown): unknown =>
  typeof data === "object" && data !== null ? (data as { type?: unknown }).type : undefined;

function parseMini(data: unknown): MiniMessage | null {
  const type = typeOf(data);
  if (typeof type !== "string" || !MINI_TYPES.has(type)) return null;
  if (type === "seek" && typeof (data as { positionMs?: unknown }).positionMs !== "number")
    return null;
  return data as MiniMessage;
}

function parseState(data: unknown): MiniState | null {
  if (typeOf(data) !== "state") return null;
  const { track, playing, positionMs, durationMs } = data as StateMessage;
  return { track, playing, positionMs, durationMs };
}

/** In the main window: tell the mini window what plays, and do what it asks. Renders nothing. */
export function MiniBroadcast({ player }: { player: Player }) {
  const state = useMiniState(player);
  const latest = useRef({ player, state });
  useEffect(() => {
    latest.current = { player, state };
  });

  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const ch = new BroadcastChannel(CHANNEL);
    channel.current = ch;
    ch.onmessage = (e: MessageEvent) => {
      const message = parseMini(e.data);
      if (!message) return;
      if (message.type === "hello") post(ch, latest.current.state);
      else obey(latest.current.player, message);
    };
    return () => {
      channel.current = null;
      ch.close();
    };
  }, []);

  const { track, playing, positionMs, durationMs } = state;
  useEffect(() => {
    if (channel.current) post(channel.current, { track, playing, positionMs, durationMs });
  }, [track, playing, positionMs, durationMs]);
  return null;
}

function post(channel: BroadcastChannel, state: MiniState): void {
  channel.postMessage({ type: "state", ...state } satisfies StateMessage);
}

/** The desktop app's mini window, at /mini: the mini player, driven from the main window. */
export function MiniWindow() {
  const [state, setState] = useState<MiniState>(NOTHING_PLAYING);
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const ch = new BroadcastChannel(CHANNEL);
    channel.current = ch;
    ch.onmessage = (e: MessageEvent) => {
      const next = parseState(e.data);
      if (next) setState(next);
    };
    ch.postMessage({ type: "hello" } satisfies MiniMessage);
    return () => {
      channel.current = null;
      ch.close();
    };
  }, []);

  const title = state.track?.title;
  useEffect(() => {
    document.title = title ? `${title} · Looptone` : "Looptone";
  }, [title]);

  return (
    <MiniPlayer
      state={state}
      send={(command) => channel.current?.postMessage(command satisfies MiniMessage)}
    />
  );
}
