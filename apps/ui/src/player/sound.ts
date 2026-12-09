// The sound settings and the pure decisions of the sound engine: when the next song starts, and
// how much to turn a song up or down.

/** The equalizer's bands, in Hz. The first is a low shelf, the last a high shelf. */
export const BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const MAX_EQ_DB = 12;
export const MAX_CROSSFADE_S = 12;

export const PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  "Bass boost": [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  "Treble boost": [0, 0, 0, 0, 0, 0, 1, 3, 5, 6],
  Vocal: [-3, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  Acoustic: [3, 3, 2, 1, 1, 1, 2, 2, 2, 1],
  Electronic: [5, 4, 1, 0, -2, 0, 1, 2, 4, 5],
} as const satisfies Record<string, readonly number[]>;

export type Preset = keyof typeof PRESETS;

export type SoundSettings = {
  /** 0 plays songs back to back with no gap. */
  readonly crossfadeS: number;
  readonly normalize: boolean;
  /** Gain of each band in dB. */
  readonly eq: readonly number[];
  /** Play songs without the singer, once karaoke is set up and each song's instrumental is made. */
  readonly karaoke: boolean;
};

export const defaultSound: SoundSettings = {
  crossfadeS: 0,
  normalize: true,
  eq: PRESETS.Flat,
  karaoke: false,
};

/** The preset these gains match, or null for the listener's own curve. */
export function presetOf(eq: readonly number[]): Preset | null {
  const names = Object.keys(PRESETS) as Preset[];
  return names.find((name) => PRESETS[name].every((db, i) => db === eq[i])) ?? null;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Stored settings can be old or hand-edited: keep what is valid, default the rest. */
export function parseSound(value: unknown): SoundSettings {
  const v = (value ?? {}) as Partial<Record<keyof SoundSettings, unknown>>;
  const eq = v.eq;
  return {
    crossfadeS: typeof v.crossfadeS === "number" ? clamp(v.crossfadeS, 0, MAX_CROSSFADE_S) : 0,
    normalize: typeof v.normalize === "boolean" ? v.normalize : true,
    eq:
      Array.isArray(eq) && eq.length === BANDS.length && eq.every((db) => typeof db === "number")
        ? eq.map((db: number) => clamp(db, -MAX_EQ_DB, MAX_EQ_DB))
        : PRESETS.Flat,
    karaoke: v.karaoke === true,
  };
}

export type Sleep =
  | { readonly kind: "off" }
  /** Pause at the time `at`, picked as `minutes` from then. */
  | { readonly kind: "at"; readonly at: number; readonly minutes: number }
  | { readonly kind: "endOfSong" };

/** The sleep timer fades the sound out over this long before it pauses. */
export const SLEEP_FADE_S = 10;

/** Normalization turns a song up by at most this much: more would clip quiet songs with loud peaks. */
export const MAX_BOOST_DB = 3;
const MAX_CUT_DB = 24;

/**
 * The gain that brings a song to YouTube's reference level. `loudnessDb` is how far above that
 * level YouTube measured the song. Unknown loudness, as for local files, plays as it is.
 */
export function normalizationGain(loudnessDb: number | null): number {
  if (loudnessDb === null || !Number.isFinite(loudnessDb)) return 1;
  return 10 ** (clamp(-loudnessDb, -MAX_CUT_DB, MAX_BOOST_DB) / 20);
}

/** Start loading the next song this long before it is due to start. */
export const PRELOAD_S = 20;
/**
 * With no crossfade the next song starts this long before the current one ends, which covers the
 * time an audio element takes to start. A gap is heard; a few ms of overlap with a song's last,
 * quiet samples is not.
 */
export const GAPLESS_LEAD_S = 0.05;
/** Within this long of the start, a timer starts the next song: time updates come only every ~250 ms. */
export const SCHEDULE_S = 1;

export type Transition =
  | { readonly kind: "wait" }
  | { readonly kind: "preload" }
  /** Start the next song in `inS` seconds, fading the two songs across `fadeS` seconds. */
  | { readonly kind: "start"; readonly inS: number; readonly fadeS: number };

/** What to do about the next song when the current one is at `positionS` of `durationS`. */
export function transition(positionS: number, durationS: number, crossfadeS: number): Transition {
  if (!Number.isFinite(durationS) || durationS <= 0) return { kind: "wait" };
  const remaining = Math.max(0, durationS - positionS);
  // A crossfade never takes more than half of a song, so a short song is still heard on its own.
  const fadeS = Math.min(crossfadeS, durationS / 2);
  const untilStart = remaining - (fadeS > 0 ? fadeS : GAPLESS_LEAD_S);
  if (untilStart > PRELOAD_S) return { kind: "wait" };
  if (untilStart > SCHEDULE_S) return { kind: "preload" };
  return { kind: "start", inS: Math.max(0, untilStart), fadeS: Math.min(fadeS, remaining) };
}
