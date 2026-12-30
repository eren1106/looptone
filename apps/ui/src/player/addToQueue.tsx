import type { Track } from "@looptone/core";
import { createContext, useContext } from "react";
import { QueueIcon } from "../components/Icons";

/** Songs, or how to load them: an album's tile doesn't have them yet. */
export type Songs = readonly Track[] | (() => Promise<readonly Track[]>);

type AddToQueue = (songs: Songs, name: string, at?: number) => void;

/**
 * Adds songs to the queue from anywhere in the tree: to its end, or at a place in the play order.
 * `name`: the song's or the album's.
 */
export const AddToQueueContext = createContext<AddToQueue | null>(null);

type Props = { songs: Songs; name: string; close: () => void };

/** "Add to queue" in a menu. */
export function AddToQueueItem({ songs, name, close }: Props) {
  const addToQueue = useContext(AddToQueueContext);
  if (!addToQueue) return null;
  return (
    <button
      type="button"
      role="menuitem"
      className="menu-item menu-pick"
      onClick={() => {
        close();
        addToQueue(songs, name);
      }}
    >
      <span className="menu-thumb">
        <QueueIcon />
      </span>
      Add to queue
    </button>
  );
}
