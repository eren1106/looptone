import { type KaraokeSetup, type KaraokeSongs, karaokeReady, type TrackId } from "@looptone/core";
import { useEffect, useSyncExternalStore } from "react";
import {
  deleteKaraokeModel,
  deleteKaraokeSongs,
  getKaraokeSetup,
  getKaraokeSongs,
  postKaraokeModel,
  postKaraokeSongs,
} from "../api";

// Karaoke's setup and the instrumentals of the songs playing now, shared by the player bar, the
// Sound settings and the sound engine. The server is asked again every second while the model
// downloads or a wanted song is being made, and not at all otherwise.

const POLL_MS = 1000;

export type KaraokeState = {
  /** Null until the server answers, and when it can't be reached. */
  setup: KaraokeSetup | null;
  /** The songs wanted now, by id. */
  songs: KaraokeSongs;
};

let state: KaraokeState = { setup: null, songs: {} };
let wanted: readonly TrackId[] = [];
let loaded = false;
let timer = 0;
const listeners = new Set<() => void>();

function set(change: Partial<KaraokeState>): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
  schedule();
}

const pending = () =>
  wanted.some((id) => {
    const song = state.songs[id];
    return !song || song.state === "queued" || song.state === "working";
  });

/** Ask again in a second while something is on its way. */
function schedule(): void {
  window.clearTimeout(timer);
  const downloading = state.setup?.model.state === "downloading";
  if (!downloading && !(pending() && karaokeReady(state.setup))) return;
  timer = window.setTimeout(() => {
    if (downloading) refreshSetup();
    if (pending()) refreshSongs();
  }, POLL_MS);
}

export function refreshSetup(): void {
  loaded = true;
  getKaraokeSetup().then(
    (setup) => set({ setup }),
    () => set({ setup: null }),
  );
}

function refreshSongs(): void {
  const asked = wanted;
  if (asked.length === 0) return;
  getKaraokeSongs(asked).then(
    (songs) => {
      if (asked === wanted) set({ songs });
    },
    () => schedule(),
  );
}

/** The songs to make instrumentals of now, the most wanted first. Pass none to stop asking. */
export function wantKaraoke(ids: readonly TrackId[]): void {
  if (ids.join() === wanted.join()) return;
  wanted = ids;
  if (ids.length === 0) {
    set({ songs: {} });
    return;
  }
  postKaraokeSongs(ids).then(
    (songs) => {
      if (ids === wanted) set({ songs });
    },
    () => schedule(),
  );
}

/** Start downloading the model. The setup follows its progress. */
export function downloadKaraokeModel(): void {
  postKaraokeModel().then(
    (setup) => set({ setup }),
    () => refreshSetup(),
  );
}

/** Delete the model and every instrumental. */
export function removeKaraoke(): void {
  deleteKaraokeModel().then(
    (setup) => set({ setup, songs: {} }),
    () => refreshSetup(),
  );
}

/** Delete the instrumentals made so far. */
export function clearKaraokeSongs(): void {
  deleteKaraokeSongs().then(
    (setup) => {
      // The songs playing now are made again if karaoke is still on.
      const asked = wanted;
      wanted = [];
      set({ setup, songs: {} });
      wantKaraoke(asked);
    },
    () => refreshSetup(),
  );
}

export const getKaraoke = (): KaraokeState => state;

export function subscribeKaraoke(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The song's instrumental is made, so karaoke can play it. */
export const instrumentalReady = (id: TrackId): boolean =>
  karaokeReady(state.setup) && state.songs[id]?.state === "ready";

/** The karaoke state, asked of the server once per page when first used. */
export function useKaraoke(): KaraokeState {
  useEffect(() => {
    if (!loaded) refreshSetup();
  }, []);
  return useSyncExternalStore(subscribeKaraoke, getKaraoke);
}
