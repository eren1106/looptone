import { NOTHING_PLAYING, type Playback, type PlayerCommand, parseCommand } from "@looptone/core";
import { useEffect, useRef, useState } from "react";
import { obey, usePlayback } from "../player/playback";
import type { Player } from "../player/usePlayer";
import { MiniPlayer } from "./MiniPlayer";

/**
 * The desktop app's mini window is a page of its own, so it reaches the main window's player over
 * this channel. The music plays only in the main window.
 */
const CHANNEL = "looptone-player";

/** Main window → mini window, whenever what the mini player shows changes. */
type StateMessage = { type: "playback"; playback: Playback };
/** Mini window → main window. "hello" asks for the state at once, as a new mini window opens. */
type MiniMessage = { type: "command"; command: PlayerCommand } | { type: "hello" };

const typeOf = (data: unknown): unknown =>
  typeof data === "object" && data !== null ? (data as { type?: unknown }).type : undefined;

/** In the main window: tell the mini window what plays, and do what it asks. Renders nothing. */
export function MiniBroadcast({ player }: { player: Player }) {
  const state = usePlayback(player);
  const latest = useRef({ player, state });
  useEffect(() => {
    latest.current = { player, state };
  });

  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const ch = new BroadcastChannel(CHANNEL);
    channel.current = ch;
    ch.onmessage = (e: MessageEvent) => {
      const type = typeOf(e.data);
      if (type === "hello") post(ch, latest.current.state);
      if (type !== "command") return;
      const command = parseCommand((e.data as { command?: unknown }).command);
      if (command) obey(latest.current.player, command);
    };
    return () => {
      channel.current = null;
      ch.close();
    };
  }, []);

  const { track, playing, positionMs, durationMs, volume } = state;
  useEffect(() => {
    if (channel.current) post(channel.current, { track, playing, positionMs, durationMs, volume });
  }, [track, playing, positionMs, durationMs, volume]);
  return null;
}

function post(channel: BroadcastChannel, playback: Playback): void {
  channel.postMessage({ type: "playback", playback } satisfies StateMessage);
}

/** The desktop app's mini window, at /mini: the mini player, driven from the main window. */
export function MiniWindow() {
  const [state, setState] = useState<Playback>(NOTHING_PLAYING);
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const ch = new BroadcastChannel(CHANNEL);
    channel.current = ch;
    // The main window is this app's own page: what it posts needs no checking.
    ch.onmessage = (e: MessageEvent) => {
      if (typeOf(e.data) === "playback") setState((e.data as StateMessage).playback);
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
      send={(command) =>
        channel.current?.postMessage({ type: "command", command } satisfies MiniMessage)
      }
    />
  );
}
