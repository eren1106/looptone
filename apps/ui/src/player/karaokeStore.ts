import { type KaraokeSetup, karaokeReady, type Track, type TrackId } from "@looptone/core";
import { useEffect, useSyncExternalStore } from "react";
import {
  deleteKaraokeModel,
  deleteKaraokeSong,
  deleteKaraokeSongs,
  getKaraokeSetup,
  getKaraokeSongs,
  postKaraokeModel,
  putKaraokeSong,
} from "../api";
import { karaokeEngine, karaokeUnsupported, Live, type Spot } from "../karaoke/live";
import type { Engine } from "../karaoke/worker";

// Karaoke's setup, the song it is on for, and how loud its singer is, shared by the player bar,
// Settings › Karaoke and the sound engine. Karaoke is turned on for one song at a time and goes off
// when another starts. The singer is taken out live (karaoke/live.ts), and the server keeps the
// finished instrumental, which plays by itself the next time. The server is asked again every
// second while the model downloads, and not at all otherwise.

const POLL_MS = 1000;
/** A song made ready because the mouse was over the button is dropped after this long. */
const READY_MS = 20_000;
/** The singer leaves "in a moment" when it is no later than this, in seconds. */
const MOMENT_S = 10;
const SINGER_KEY = "looptone.karaoke.singer";

export type KaraokeState = {
  /** The song karaoke is on for, or null when it is off. Never stored: a reload turns it off. */
  on: TrackId | null;
  /** Null until the server answers, and when it can't be reached. */
  setup: KaraokeSetup | null;
  /** Why this browser can't take singers out, or null when it can (or isn't asked yet). */
  unsupported: string | null;
  /** What takes singers out here, or null while the browser isn't asked yet. */
  engine: Engine | null;
  /** How loud the singer is, from 0 for not at all to 1 for as in the song. */
  singer: number;
  /** The singer is being taken out for the first time, so the song still plays as it is. */
  starting: boolean;
  /**
   * The second at which the singer leaves the song, on a computer slower than the song. Null when
   * the song ends before that, undefined when it is only a moment.
   */
  leavesAt: number | null | undefined;
  /** Why the singer can't be taken out of this song. */
  failed: string | null;
};

function loadSinger(): number {
  const level = Number(localStorage.getItem(SINGER_KEY));
  return level >= 0 && level <= 1 ? level : 0;
}

let state: KaraokeState = {
  on: null,
  setup: null,
  unsupported: null,
  engine: null,
  singer: loadSinger(),
  starting: false,
  leavesAt: undefined,
  failed: null,
};
/** The song karaoke is on for or is made ready for, and whether the server has its instrumental. */
let song: { track: Track; saved: boolean | null } | null = null;
/** Takes the singer out of that song. Null when the server's instrumental does. */
let live: Live | null = null;
/** A song that was heard, and is still being made to be saved for the next time. */
let finishing: Live | null = null;
let spot: () => Spot & { duration: number } = () => ({ seconds: 0, playing: false, duration: 0 });
let loaded = false;
let pollTimer = 0;
let readyTimer = 0;
const listeners = new Set<() => void>();

function set(change: Partial<KaraokeState>): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
  schedule();
}

/** Ask again in a second while the model downloads. */
function schedule(): void {
  window.clearTimeout(pollTimer);
  if (state.setup?.model.state !== "downloading") return;
  pollTimer = window.setTimeout(refreshSetup, POLL_MS);
}

function hearSetup(setup: KaraokeSetup | null): void {
  set({ setup });
  // Karaoke may have been turned on while the model was still on its way.
  run();
}

export function refreshSetup(): void {
  loaded = true;
  getKaraokeSetup().then(hearSetup, () => hearSetup(null));
}

/** Make `track` the song to take the singer out of, and find out whether that was done before. */
function choose(track: Track): void {
  if (song?.track.id === track.id) return;
  drop();
  const chosen: NonNullable<typeof song> = { track, saved: null };
  song = chosen;
  getKaraokeSongs([track.id])
    .then(
      (ready) => {
        chosen.saved = track.id in ready;
      },
      () => {
        chosen.saved = false;
      },
    )
    .then(() => {
      if (song === chosen) run();
    });
}

function drop(): void {
  live?.close();
  live = null;
  song = null;
}

/** How the singer of the live song leaves now. */
function leaving(own: Live): Pick<KaraokeState, "starting" | "leavesAt"> {
  const { seconds } = spot();
  const from = own.clearFrom;
  return {
    starting: state.starting && !own.covers(seconds),
    leavesAt: from != null && from < seconds + MOMENT_S ? undefined : from,
  };
}

/** Start or go on taking the singer out, when that is needed and possible now. */
function run(): void {
  const { engine } = state;
  if (!song || song.saved === null || !karaokeReady(state.setup) || !engine || state.unsupported)
    return;
  const on = state.on === song.track.id;
  // The server's instrumental has no singer at all, so it can't play with a little of them.
  if (!live && !(song.saved && state.singer === 0)) {
    const { duration, ...at } = spot();
    const { track, saved } = song;
    const length = duration || (track.durationMs ?? 0) / 1000;
    // Only one song is made at a time, and the one being heard goes first.
    endFinishing();
    const own = new Live(track, engine, at, length, !saved, {
      onChange: () => {
        if (live === own) set(leaving(own));
      },
      onFile: (file) => {
        if (finishing === own) endFinishing();
        putKaraokeSong(track.id, track, file).then(
          (setup) => {
            if (song?.track.id === track.id) song.saved = true;
            set({ setup });
          },
          // It played all the same, and is made again next time.
          () => {},
        );
      },
      onFailed: (reason, failed) => {
        if (finishing === own) endFinishing();
        if (live !== own) return;
        own.close();
        live = null;
        if (failed === "graphics card") {
          set({ engine: "processor" });
          run();
          return;
        }
        song = null;
        set({ starting: false, failed: state.on === track.id ? reason : null });
      },
    });
    live = own;
  }
  live?.make(on ? "all" : "ready");
  state = { ...state, starting: on && live !== null };
  set(live ? leaving(live) : {});
}

function endFinishing(): void {
  finishing?.close();
  finishing = null;
}

/** Turn karaoke on for the song playing, or off with null. */
export function setKaraokeOn(track: Track | null): void {
  const id = track?.id ?? null;
  if (id === state.on) return;
  window.clearTimeout(readyTimer);
  set({ on: id, failed: null, starting: id !== null });
  if (!track) {
    // What is made so far stays until another song starts, to go on from.
    live?.make("none");
    return;
  }
  choose(track);
  run();
}

/** The song playing is another one now: karaoke goes off, and what was made for the last goes. */
export function endKaraoke(now: TrackId | undefined): void {
  if (song && song.track.id !== now) {
    // A computer slower than the song isn't done yet. It goes on, so that the song plays without
    // its singer from the start the next time.
    if (live?.heard && state.on === song.track.id && !song.saved) {
      endFinishing();
      finishing = live;
      live = null;
    }
    drop();
  }
  if (state.on !== null && state.on !== now) setKaraokeOn(null);
}

/** Get ready to turn karaoke on for this song, so that it starts at once. */
export function readyKaraoke(track: Track): void {
  if (state.on === track.id || !karaokeReady(state.setup) || state.unsupported) return;
  choose(track);
  run();
  window.clearTimeout(readyTimer);
  readyTimer = window.setTimeout(() => {
    if (state.on === null) drop();
  }, READY_MS);
}

/** Set how loud the singer is. This device keeps it for the next songs. */
export function setSinger(singer: number): void {
  try {
    localStorage.setItem(SINGER_KEY, String(singer));
  } catch {
    // Storage full or blocked: the setting holds until the page reloads.
  }
  state = { ...state, singer };
  // Before anyone hears of it: the server's instrumental plays on until the song can play live.
  if (state.on !== null) run();
  set({});
}

/** Start downloading the model. The setup follows its progress. */
export function downloadKaraokeModel(): void {
  postKaraokeModel().then(hearSetup, refreshSetup);
}

/** Delete the model and every instrumental. */
export function removeKaraoke(): void {
  setKaraokeOn(null);
  drop();
  endFinishing();
  deleteKaraokeModel().then(hearSetup, refreshSetup);
}

/** Delete the instrumentals made so far, or only those of `ids`. */
export async function clearKaraokeSongs(ids?: readonly TrackId[]): Promise<void> {
  const clear = ids
    ? Promise.all(ids.map(deleteKaraokeSong)).then((answers) => answers.at(-1) ?? state.setup)
    : deleteKaraokeSongs();
  await clear.then((setup) => {
    // The song karaoke is on for is made again if its instrumental was one of them.
    if (song && (!ids || ids.includes(song.track.id))) song.saved = false;
    hearSetup(setup);
  }, refreshSetup);
}

export const getKaraoke = (): KaraokeState => state;

/** What takes the singer out of the song in `id`, if it is taken out live. */
export const liveKaraoke = (id: TrackId): Live | null => (live?.track.id === id ? live : null);

/** The server's instrumental can play this song: karaoke is on for it, with no singer at all. */
export const playsInstrumental = (id: TrackId): boolean =>
  state.on === id && state.singer === 0 && song?.saved === true && song.track.id === id && !live;

/** Karaoke starts from where the sound engine says the song is. */
export function followSpot(read: typeof spot): void {
  spot = read;
}

export function subscribeKaraoke(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The karaoke state, asked of the server and the browser once per page when first used. */
export function useKaraoke(): KaraokeState {
  useEffect(() => {
    if (loaded) return;
    refreshSetup();
    Promise.all([karaokeUnsupported(), karaokeEngine()]).then(([unsupported, engine]) => {
      set({ unsupported, engine });
      run();
    });
  }, []);
  return useSyncExternalStore(subscribeKaraoke, getKaraoke);
}
