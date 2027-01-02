// Back: a button on Android, a swipe from the edge on an iPhone, the browser's own elsewhere. All of them
// move through the page's history, so each screen opened is an entry there. So is each layer over a
// screen, such as Now Playing: Back closes the layer, and the screen under it stays as it was.

import { useEffect, useRef } from "react";

/** What an entry of the history holds. */
export type Entry = {
  /** The screens opened since the sidebar last started over. The app's own Back shows above 0. */
  depth: number;
  /** The screen's own, which the layers over it share. */
  key: string;
  /** The names of the layers over the screen, the first one opened first. */
  layers: readonly string[];
};

export function entryOf(state: unknown): Entry {
  const { depth, key, layers } = (state ?? {}) as Partial<Entry>;
  return {
    depth: typeof depth === "number" ? depth : 0,
    key: typeof key === "string" ? key : "",
    layers: Array.isArray(layers) ? layers : [],
  };
}

export const newKey = () => Math.random().toString(36).slice(2);

type Layer = { name: string; close: () => void };

/** The layers open now, the first one opened first. */
const open: Layer[] = [];
/** How a layer opens again when the history goes forward to it. */
const reopen = new Map<string, () => void>();
/** The history was told to move, and has not arrived yet. */
let moving = false;
/** What waits for it to arrive. */
const waiting: (() => void)[] = [];

function move(by: number): void {
  moving = true;
  history.go(by);
}

/** Bring the history in step with the layers that are open. */
function settle(): void {
  if (moving) return;
  const entry = entryOf(history.state);
  for (let n = entry.layers.length; n < open.length; n++)
    history.pushState({ ...entry, layers: open.slice(0, n + 1).map((l) => l.name) }, "");
  if (open.length < entry.layers.length) move(open.length - entry.layers.length);
}

/** A layer opened. Returns what to call once it is closed. */
export function openLayer(name: string, close: () => void): () => void {
  const layer = { name, close };
  open.push(layer);
  settle();
  return () => {
    const at = open.indexOf(layer);
    if (at >= 0) open.splice(at, 1);
    // Not at once: what closed the layer may open a screen, which then takes over the layer's entry.
    setTimeout(settle);
  };
}

/** Open a screen: a new entry, in place of the layers over the screen it came from. */
export function openScreen(depth: number, url: string, then: (entry: Entry) => void): void {
  if (moving) {
    waiting.push(() => openScreen(depth, url, then));
    return;
  }
  const entry: Entry = { depth, key: newKey(), layers: [] };
  if (entryOf(history.state).layers.length > 0) history.replaceState(entry, "", url);
  else history.pushState(entry, "", url);
  then(entry);
}

/** Go back to the screen before this one, whatever is open over it. */
export function leaveScreen(): void {
  if (moving) waiting.push(leaveScreen);
  else move(-1 - entryOf(history.state).layers.length);
}

/**
 * The history arrived at another entry, by the user's hand or by this file's. Opens or closes layers to
 * match it, and returns it.
 */
export function arrive(): Entry {
  moving = false;
  const entry = entryOf(history.state);
  while (open.length > entry.layers.length) open.pop()?.close();
  // Forward again, to a layer that Back had closed.
  const next = entry.layers[open.length];
  if (next !== undefined) reopen.get(next)?.();
  setTimeout(() => {
    settle();
    if (!moving) for (const go of waiting.splice(0)) go();
  });
  return entry;
}

/** While `isOpen`, Back calls `close` and does nothing else. Forward calls `again`, where it can. */
export function useLayer(name: string, isOpen: boolean, close: () => void, again?: () => void) {
  const now = useRef({ close, again });
  now.current = { close, again };
  useEffect(
    () => (isOpen ? openLayer(name, () => now.current.close()) : undefined),
    [name, isOpen],
  );
  const canReopen = again !== undefined;
  useEffect(() => {
    if (!canReopen) return;
    reopen.set(name, () => now.current.again?.());
    return () => {
      reopen.delete(name);
    };
  }, [name, canReopen]);
}
