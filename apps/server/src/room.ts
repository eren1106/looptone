import {
  type ClientMessage,
  NOTHING_PLAYING,
  type Playback,
  parseClientMessage,
  type QueuedSong,
  type Role,
  type ServerMessage,
} from "@looptone/core";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";

/** A connected device. `role` is null until it says hello, and after another player replaced it. */
export type Device = { role: Role | null; name: string };

type Socket = ServerWebSocket<Device>;

/** A "play" command carries a whole playlist; nothing a device sends needs more. */
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;

export type Room = ReturnType<typeof createRoom>;

/**
 * The devices that share one player. One device plays the music: the desktop window, or a phone
 * that chose to play there. The others are remotes: they see what plays and send commands, which
 * the server passes to the player with the remote's name. The latest device to say hello as the
 * player becomes it, and the one before is told it was replaced.
 */
export function createRoom() {
  let player: Socket | null = null;
  const remotes = new Set<Socket>();
  /** The player's last report, so that a remote that joins sees it at once. */
  let playback: Playback = NOTHING_PLAYING;
  let upNext: QueuedSong[] = [];

  const send = (ws: Socket, message: ServerMessage) => ws.send(JSON.stringify(message));
  const toRemotes = (message: ServerMessage) => {
    const text = JSON.stringify(message);
    for (const remote of remotes) remote.send(text);
  };
  const announce = () => {
    const message: ServerMessage = {
      type: "room",
      player: player?.data.name ?? null,
      remotes: [...remotes].map((r) => r.data.name),
    };
    if (player) send(player, message);
    toRemotes(message);
  };
  const forgetPlayer = () => {
    player = null;
    playback = NOTHING_PLAYING;
    upNext = [];
    toRemotes({ type: "playback", playback });
    toRemotes({ type: "queue", upNext });
  };

  function leave(ws: Socket): void {
    if (ws === player) forgetPlayer();
    remotes.delete(ws);
    ws.data.role = null;
  }

  function receive(ws: Socket, message: ClientMessage): void {
    switch (message.type) {
      case "hello":
        leave(ws);
        ws.data.name = message.name;
        ws.data.role = message.role;
        if (message.role === "player") {
          if (player) {
            send(player, { type: "replaced" });
            player.data.role = null;
            forgetPlayer();
          }
          player = ws;
        } else {
          remotes.add(ws);
          send(ws, { type: "playback", playback });
          send(ws, { type: "queue", upNext });
        }
        announce();
        return;
      case "playback":
        if (ws !== player) return;
        playback = message.playback;
        toRemotes(message);
        return;
      case "queue":
        if (ws !== player) return;
        upNext = message.upNext;
        toRemotes(message);
        return;
      case "command":
        if (player && remotes.has(ws))
          send(player, { type: "command", command: message.command, from: ws.data.name });
    }
  }

  const websocket: WebSocketHandler<Device> = {
    maxPayloadLength: MAX_MESSAGE_BYTES,
    message(ws, raw) {
      const message = parseClientMessage(typeof raw === "string" ? raw : raw.toString());
      if (message) receive(ws, message);
    },
    close(ws) {
      const known = ws.data.role !== null;
      leave(ws);
      if (known) announce();
    },
  };

  return {
    websocket,
    /**
     * Open a device's WebSocket. A page from another site must not drive the player, and a
     * WebSocket ignores the browser's same-origin rules, so its Origin must match the server.
     */
    upgrade(req: Request, server: Server<Device>): Response | undefined {
      const origin = req.headers.get("origin");
      if (origin && URL.parse(origin)?.host !== req.headers.get("host"))
        return new Response("Another site may not connect.", { status: 403 });
      if (server.upgrade(req, { data: { role: null, name: "" } })) return undefined;
      return new Response("Expected a WebSocket.", { status: 400 });
    },
    /** The names of the connected remotes. */
    remotes: () => [...remotes].map((r) => r.data.name),
  };
}
