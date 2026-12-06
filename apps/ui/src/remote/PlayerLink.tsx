import type { ClientMessage, Playback, QueuedSong } from "@looptone/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { obey, usePlayback } from "../player/playback";
import { queueView } from "../player/player";
import type { Notify, Player } from "../player/usePlayer";
import { useRoom } from "./useRoom";

/** Remotes move the position on their own between reports; a report fixes any drift. */
const RESYNC_MS = 10_000;
const DRIFT_MS = 1500;
/** A remote shows this many songs of what comes next. */
const UP_NEXT = 50;

type Sent = { playback: Playback; at: number };

/** Whether remotes need a new report: something they can't work out on their own changed. */
function worthSending(last: Sent | null, next: Playback, now: number): boolean {
  if (!last) return true;
  const { playback: was, at } = last;
  if (
    was.track?.id !== next.track?.id ||
    was.playing !== next.playing ||
    was.durationMs !== next.durationMs ||
    was.volume !== next.volume
  )
    return true;
  const expected = was.playing ? was.positionMs + (now - at) : was.positionMs;
  return Math.abs(next.positionMs - expected) > DRIFT_MS || now - at > RESYNC_MS;
}

type Props = {
  player: Player;
  notify: Notify;
  /** What remotes call this device. */
  name: string;
  /** Another device took over playing. Without this, the player just stops taking commands. */
  onReplaced?: () => void;
};

/**
 * On the device that plays the music: join the server's room as the player, tell the remotes what
 * plays and what comes next, and do what they ask. Renders nothing.
 */
export function PlayerLink({ player, notify, name, onReplaced }: Props) {
  const playback = usePlayback(player);
  const { fromYou } = queueView(player.state);
  // The entries are new objects on every render: the list changes only when its songs, or who
  // added them, do.
  const upNextKey = fromYou.map((e) => `${e.track.id}:${e.by}`).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on upNextKey, see above.
  const upNext = useMemo<QueuedSong[]>(
    () => fromYou.slice(0, UP_NEXT).map(({ track, by }) => ({ track, addedBy: by })),
    [upNextKey],
  );
  const latest = useRef({ player, playback, upNext, notify, onReplaced });
  useEffect(() => {
    latest.current = { player, playback, upNext, notify, onReplaced };
  });

  const [replaced, setReplaced] = useState(false);
  const sent = useRef<Sent | null>(null);
  const { connected, send } = useRoom({
    hello: replaced ? null : { type: "hello", role: "player", name },
    onOpen: (sendNow: (message: ClientMessage) => void) => {
      const now = latest.current;
      sent.current = { playback: now.playback, at: Date.now() };
      sendNow({ type: "playback", playback: now.playback });
      sendNow({ type: "queue", upNext: now.upNext });
    },
    onMessage: (message) => {
      const now = latest.current;
      if (message.type === "replaced") {
        setReplaced(true);
        now.onReplaced?.();
        return;
      }
      if (message.type !== "command") return;
      const { command, from } = message;
      obey(now.player, command, from);
      if (command.type === "add")
        now.notify(
          command.tracks.length === 1
            ? `${from} added "${command.tracks[0]?.title}"`
            : `${from} added ${command.tracks.length} songs`,
        );
    },
  });

  useEffect(() => {
    if (!connected) return;
    const now = Date.now();
    if (!worthSending(sent.current, playback, now)) return;
    sent.current = { playback, at: now };
    send({ type: "playback", playback });
  });

  useEffect(() => {
    if (connected) send({ type: "queue", upNext });
  }, [connected, send, upNext]);

  return null;
}
