import {
  KARAOKE_VOICES,
  type KaraokeMade,
  type KaraokeSetup,
  type KaraokeVoices,
  karaokeVoices,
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
  putKaraokeSong,
} from "../api";
import { karaokeEngine, karaokeUnsupported, Live, type Spot } from "../karaoke/live";
import type { Engine } from "../karaoke/worker";
import { inPhoneApp, savesKaraoke } from "../platform";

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
const VOICES_KEY = "looptone.karaoke.voices";
const REMOVER_KEY = "looptone.karaoke.remover";

/** What takes all vocals out: the model that does it best, or the light one. */
export type Remover = Exclude<KaraokeVoices, "lead">;

export type KaraokeState = {
  /** The song karaoke is on for, or null when it is off. Never stored: a reload turns it off. */
  on: TrackId | null;
  /** Null until the server answers, and when it can't be reached. */
  setup: KaraokeSetup | null;
  /** Why this browser can't take singers out, or null when it can (or isn't asked yet). */
  unsupported: string | null;
  /** What takes singers out here, or null while the browser isn't asked yet. */
  engine: Engine | null;
  /** The voices to take out, once their model is here: `remover`, or the lead singer's alone. */
  voices: KaraokeVoices;
  /** What takes all vocals out, once it is here. */
  remover: Remover;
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

const remover: Remover =
  inPhoneApp || localStorage.getItem(REMOVER_KEY) === "light" ? "light" : "all";
let state: KaraokeState = {
  on: null,
  setup: null,
  unsupported: null,
  engine: null,
  voices: localStorage.getItem(VOICES_KEY) === "lead" ? "lead" : remover,
  remover,
  singer: loadSinger(),
  starting: false,
  leavesAt: undefined,
  failed: null,
};
/** The song karaoke is on for or is made ready for, and the voices the server has it without. */
let song: { track: Track; saved: ReadonlySet<KaraokeVoices> | null } | null = null;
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

/** Ask again in a second while a model downloads. */
function schedule(): void {
  window.clearTimeout(pollTimer);
  const { setup } = state;
  if (!KARAOKE_VOICES.some((voices) => setup?.[voices].model.state === "downloading")) return;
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
        chosen.saved = new Set(ready[track.id]);
      },
      () => {
        chosen.saved = new Set();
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

/** The voices karaoke takes out now: others than asked for until the model for those is here. */
export const voicesNow = ({ setup, voices, remover } = state): KaraokeVoices | null =>
  karaokeVoices(setup, voices, remover);

/** Start or go on taking the singer out, when that is needed and possible now. */
function run(): void {
  const voices = voicesNow();
  if (!song?.saved || !voices || !state.engine || state.unsupported) return;
  // The light model is quick enough on any processor.
  const engine = voices === "light" ? "processor" : state.engine;
  const on = state.on === song.track.id;
  const saved = song.saved.has(voices);
  if (live && live.voices !== voices) {
    live.close();
    live = null;
  }
  // The server's instrumental has no singer at all, so it can't play with a little of them.
  if (!live && !(saved && state.singer === 0)) {
    const { duration, ...at } = spot();
    const { track } = song;
    const length = duration || (track.durationMs ?? 0) / 1000;
    // Only one song is made at a time, and the one being heard goes first.
    endFinishing();
    const own = new Live(track, voices, engine, at, length, savesKaraoke && !saved, {
      onChange: () => {
        if (live === own) set(leaving(own));
      },
      onFile: (file) => {
        if (finishing === own) endFinishing();
        putKaraokeSong(voices, track, file).then(
          (setup) => {
            if (song?.saved && song.track.id === track.id)
              song.saved = new Set([...song.saved, voices]);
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
    if (
      savesKaraoke &&
      live?.heard &&
      state.on === song.track.id &&
      !song.saved?.has(live.voices)
    ) {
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
  if (state.on === track.id || !voicesNow() || state.unsupported) return;
  choose(track);
  run();
  window.clearTimeout(readyTimer);
  readyTimer = window.setTimeout(() => {
    if (state.on === null) drop();
  }, READY_MS);
}

/** Change a setting that this device keeps for the next songs. */
function keep(key: string, value: string, change: Partial<KaraokeState>): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage full or blocked: the setting holds until the page reloads.
  }
  state = { ...state, ...change };
  // Before anyone hears of it: the server's instrumental plays on until the song can play live.
  if (state.on !== null) run();
  set({});
}

/** Set how loud the singer is. */
export const setSinger = (singer: number): void => keep(SINGER_KEY, String(singer), { singer });

/** Download a model that was asked for, if it isn't here. */
function need(voices: KaraokeVoices): void {
  const model = state.setup?.[voices].model.state;
  if (model === "missing" || model === "failed") downloadKaraokeModel(voices);
}

/** Take out only the lead singer, or all vocals. */
export function setBackingVocals(kept: boolean): void {
  const voices = kept ? "lead" : state.remover;
  keep(VOICES_KEY, kept ? "lead" : "all", { voices });
  need(voices);
}

const keepRemover = (remover: Remover) =>
  keep(REMOVER_KEY, remover, { remover, voices: state.voices === "lead" ? "lead" : remover });

/** Choose what takes all vocals out. The one used so far goes on until this one is here. */
export function setKaraokeRemover(remover: Remover): void {
  keepRemover(remover);
  need(remover);
}

/** Start downloading a model. The setup follows its progress. */
export function downloadKaraokeModel(voices: KaraokeVoices): void {
  postKaraokeModel(voices).then(hearSetup, refreshSetup);
}

/** Delete a model and every instrumental made with it, or stop its download. */
export function removeKaraoke(voices: KaraokeVoices): void {
  const now = voicesNow();
  if (now === null || now === voices) {
    setKaraokeOn(null);
    drop();
  } else if (song?.saved) song.saved = new Set([...song.saved].filter((v) => v !== voices));
  // The other one is the choice from now on.
  const other = voices === "light" ? "all" : "light";
  if (voices === state.remover && state.setup?.[other].model.state === "ready") keepRemover(other);
  if (finishing?.voices === voices) endFinishing();
  deleteKaraokeModel(voices).then(hearSetup, refreshSetup);
}

/** Delete the instrumentals made so far, or only those in `picked`. */
export async function clearKaraokeSongs(
  picked?: readonly Pick<KaraokeMade, "id" | "voices">[],
): Promise<void> {
  const clear = picked
    ? Promise.all(picked.map(deleteKaraokeSong)).then((answers) => answers.at(-1) ?? state.setup)
    : deleteKaraokeSongs();
  await clear.then((setup) => {
    // The song karaoke is on for is made again if its instrumental was one of them.
    if (song?.saved) {
      const { track, saved } = song;
      const gone = (v: KaraokeVoices) =>
        !picked || picked.some((p) => p.id === track.id && p.voices === v);
      song.saved = new Set([...saved].filter((v) => !gone(v)));
    }
    hearSetup(setup);
  }, refreshSetup);
}

export const getKaraoke = (): KaraokeState => state;

/** What takes the singer out of the song in `id`, if it is taken out live. */
export const liveKaraoke = (id: TrackId): Live | null => (live?.track.id === id ? live : null);

/**
 * The voices this song plays without from the server's instrumental, which can when karaoke is on
 * for it with no singer at all. Null when it plays another way.
 */
export function instrumentalOf(id: TrackId): KaraokeVoices | null {
  if (state.on !== id || state.singer !== 0 || live || song?.track.id !== id) return null;
  const voices = voicesNow();
  return voices && song.saved?.has(voices) ? voices : null;
}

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
