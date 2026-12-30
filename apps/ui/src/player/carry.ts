import type { HTMLAttributes } from "react";
import type { Songs } from "./addToQueue";

type Carried = { songs: Songs; name: string };

/** What is being dragged to the queue: while a drag is on its way, the browser won't tell. */
let carried: Carried | null = null;
export const carriedSongs = () => carried;

/** Makes a song's or an album's tile drag to the queue panel. */
export const carry = (songs: Songs, name: string): HTMLAttributes<HTMLElement> => ({
  draggable: true,
  onDragStart: (e) => {
    carried = { songs, name };
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData("text/plain", name);
  },
  onDragEnd: () => {
    carried = null;
  },
});
