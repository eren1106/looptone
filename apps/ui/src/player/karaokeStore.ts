import {
  type KaraokeSetup,
  type KaraokeSong,
  type KaraokeSongs,
  karaokeReady,
  type Track,
  type TrackId,
} from "@looptone/core";
import { useEffect, useSyncExternalStore } from "react";
import {
  deleteKaraokeModel,
  deleteKaraokeSong,
  deleteKaraokeSongs,
  getKaraokeSetup,
  getKaraokeSongs,
  postKaraokeModel,
} from "../api";
import { karaokeUnsupported, makeInstrumental } from "../karaoke/maker";

// Karaoke's setup, the song it is on for, and that song's instrumental, shared by the player bar,
// Settings › Karaoke and the sound engine. Karaoke is turned on for one song at a time and goes off
// when another starts. This page makes the instrumentals and the server keeps them. The server is
// asked again every second while the model downloads, and not at all otherwise.

const POLL_MS = 1000;

export type KaraokeState = {
  /** The song karaoke is on for, or null when it is off. Never stored: a reload turns it off. */
  on: TrackId | null;
  /** Null until the server answers, and when it can't be reached. */
  setup: KaraokeSetup | null;
  /** Why this browser can't make karaoke songs, or null when it can (or isn't asked yet). */
  unsupported: string | null;
  /** The songs wanted now, by id. */
  songs: KaraokeSongs;
};

let state: KaraokeState = { on: null, setup: null, unsupported: null, songs: {} };
let wanted: readonly TrackId[] = [];
/** The song karaoke is on for, sent with its instrumental so that Settings can name it. */
let onTrack: Track | null = null;
let loaded = false;
let timer = 0;
/** The song being made. */
let job: { id: TrackId; stop: AbortController } | null = null;
/** The wanted songs the server hasn't said it has yet: nothing is made until it answers. */
let checking: readonly TrackId[] | null = null;
const listeners = new Set<() => void>();

function set(change: Partial<KaraokeState>): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
  schedule();
  pump();
}

/** Change a wanted song's state. A song no longer wanted is left out. */
function setSong(id: TrackId, song: KaraokeSong): void {
  if (wanted.includes(id)) set({ songs: { ...state.songs, [id]: song } });
}

/** Ask again in a second while the model downloads. */
function schedule(): void {
  window.clearTimeout(timer);
  if (state.setup?.model.state !== "downloading") return;
  timer = window.setTimeout(refreshSetup, POLL_MS);
}

/** Make the next waiting song, once the model is here and nothing else is being made. */
function pump(): void {
  if (job || checking || !karaokeReady(state.setup) || state.unsupported) return;
  const id = wanted.find((w) => state.songs[w]?.state === "queued");
  if (!id) return;
  const stop = new AbortController();
  job = { id, stop };
  setSong(id, { state: "working", percent: 0 });
  const track = onTrack?.id === id ? onTrack : null;
  makeInstrumental(id, track, (percent) => setSong(id, { state: "working", percent }), stop.signal)
    .then(
      (setup) => {
        setSong(id, { state: "ready" });
        set({ setup });
      },
      (e: unknown) => {
        // Stopped because it is no longer wanted, or karaoke was turned off or removed.
        if (stop.signal.aborted) setSong(id, { state: "queued" });
        else setSong(id, { state: "failed", reason: (e as Error).message });
      },
    )
    .finally(() => {
      job = null;
      pump();
    });
}

export function refreshSetup(): void {
  loaded = true;
  getKaraokeSetup().then(
    (setup) => set({ setup }),
    () => set({ setup: null }),
  );
}

/** Turn karaoke on for the song playing, or off with null. Its instrumental is made if need be. */
export function setKaraokeOn(track: Track | null): void {
  const id = track?.id ?? null;
  if (id === state.on) return;
  onTrack = track;
  set({ on: id });
  want(id ? [id] : []);
}

/** The songs to make instrumentals of now, the most wanted first. Pass none to stop. */
function want(ids: readonly TrackId[]): void {
  if (ids.join() === wanted.join()) return;
  wanted = ids;
  if (job && !ids.includes(job.id)) job.stop.abort();
  // Songs already known keep their state; the rest, and those that failed, wait their turn.
  const songs: KaraokeSongs = {};
  for (const id of ids) {
    const known = state.songs[id];
    songs[id] = known && known.state !== "failed" ? known : { state: "queued" };
  }
  const asked = ids;
  checking = ids.length ? ids : null;
  set({ songs });
  if (ids.length === 0) return;
  getKaraokeSongs(ids)
    .then(
      (ready) => {
        if (asked === wanted) set({ songs: { ...state.songs, ...ready } });
      },
      () => {},
    )
    .finally(() => {
      if (checking === asked) checking = null;
      pump();
    });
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
  setKaraokeOn(null);
  deleteKaraokeModel().then(
    (setup) => set({ setup, songs: {} }),
    () => refreshSetup(),
  );
}

/**
 * Delete the instrumentals made so far, or only those of `ids`. The song karaoke is on for is
 * made again if it was one of them.
 */
export async function clearKaraokeSongs(ids?: readonly TrackId[]): Promise<void> {
  const clear = ids
    ? Promise.all(ids.map(deleteKaraokeSong)).then((answers) => answers.at(-1) ?? state.setup)
    : deleteKaraokeSongs();
  await clear.then(
    (setup) => {
      const asked = wanted;
      wanted = [];
      set({ setup, songs: {} });
      want(asked);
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

/** The karaoke state, asked of the server and the browser once per page when first used. */
export function useKaraoke(): KaraokeState {
  useEffect(() => {
    if (loaded) return;
    refreshSetup();
    karaokeUnsupported().then((unsupported) => set({ unsupported }));
  }, []);
  return useSyncExternalStore(subscribeKaraoke, getKaraoke);
}
