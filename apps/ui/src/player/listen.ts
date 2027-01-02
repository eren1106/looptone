import type { PlayReport, Track } from "@looptone/core";

/** One listen to a song: from the moment it starts until it stops being the current song. */
export type Listen = {
  readonly id: string;
  readonly track: Track;
  readonly playedAt: number;
  /** Time actually heard. */
  readonly msListened: number;
  readonly positionMs: number;
  readonly ended: boolean;
  /** The playhead at the last time update. Null after a start or a seek, so a jump never counts. */
  readonly lastMs: number | null;
};

/** A longer step between two time updates is a jump, not listening. */
export const MAX_STEP_MS = 5000;

export const startListen = (
  id: string,
  track: Track,
  playedAt: number,
  fromMs: number,
): Listen => ({
  id,
  track,
  playedAt,
  msListened: 0,
  positionMs: fromMs,
  ended: false,
  lastMs: null,
});

/** The audio reported a new position while playing. */
export function heard(listen: Listen, positionMs: number): Listen {
  const step = listen.lastMs === null ? 0 : positionMs - listen.lastMs;
  const counted = step > 0 && step <= MAX_STEP_MS ? step : 0;
  return { ...listen, msListened: listen.msListened + counted, positionMs, lastMs: positionMs };
}

/** Fill in a length the song came without, now that its audio tells it. */
export const withLength = (listen: Listen, durationMs: number): Listen =>
  listen.track.durationMs > 0 || durationMs <= 0
    ? listen
    : { ...listen, track: { ...listen.track, durationMs: Math.round(durationMs) } };

/** The user moved the playhead. */
export const seeked = (listen: Listen, positionMs: number): Listen => ({
  ...listen,
  positionMs,
  lastMs: null,
});

/** The song played to its end. */
export const finished = (listen: Listen, durationMs: number): Listen => ({
  ...listen,
  ended: true,
  positionMs: durationMs > 0 ? durationMs : listen.positionMs,
  lastMs: null,
});

/** Closer to the end than this, resuming starts the song over instead. */
const NEAR_END_MS = 5000;

/** Where to resume a song that stopped at `positionMs`. */
export const resumeFrom = (positionMs: number, durationMs: number): number =>
  durationMs > 0 && positionMs > durationMs - NEAR_END_MS ? 0 : positionMs;

/** What to tell the server. Null until some of the song was heard: a song that never loaded is no play. */
export function toReport(listen: Listen): PlayReport | null {
  if (listen.msListened <= 0 && !listen.ended) return null;
  return {
    track: listen.track,
    playedAt: listen.playedAt,
    msListened: Math.round(listen.msListened),
    positionMs: Math.round(listen.positionMs),
    ended: listen.ended,
  };
}

/** A random id for a listen. Works on plain http too, where crypto.randomUUID is missing. */
export function newListenId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
