import { parseTrack, type Track } from "./types";

/**
 * What plays on the player, as the mini player and a phone show it. Only the window that plays
 * the music has it; the others get it in messages.
 */
export type Playback = {
  track: Track | null;
  playing: boolean;
  positionMs: number;
  /** 0 when the length is not known yet. */
  durationMs: number;
  /** 0 to 1. 0 when muted. */
  volume: number;
};

export const NOTHING_PLAYING: Playback = {
  track: null,
  playing: false,
  positionMs: 0,
  durationMs: 0,
  volume: 1,
};

/** What another window or device asks of the player. */
export type PlayerCommand =
  | { type: "toggle" }
  | { type: "next" }
  | { type: "previous" }
  | { type: "seek"; positionMs: number }
  | { type: "volume"; volume: number }
  /** Play `tracks` from `start`, in place of the queue. */
  | { type: "play"; tracks: Track[]; start: number }
  /** Add `tracks` to the end of the queue. */
  | { type: "add"; tracks: Track[] };

/** A long playlist is fine; a message that would stall the player is not. */
const MAX_TRACKS = 2000;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isMs = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

function parseTracks(value: unknown): Track[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TRACKS) return null;
  const tracks = value.map(parseTrack);
  return tracks.every((t) => t !== null) ? (tracks as Track[]) : null;
}

/** Parse an untrusted command. Returns null when its shape is wrong. */
export function parseCommand(value: unknown): PlayerCommand | null {
  if (!isRecord(value)) return null;
  switch (value.type) {
    case "toggle":
    case "next":
    case "previous":
      return { type: value.type };
    case "seek":
      return isMs(value.positionMs) ? { type: "seek", positionMs: value.positionMs } : null;
    case "volume": {
      const { volume } = value;
      return isMs(volume) && volume <= 1 ? { type: "volume", volume } : null;
    }
    case "play": {
      const tracks = parseTracks(value.tracks);
      const { start } = value;
      if (!tracks || !Number.isInteger(start)) return null;
      return (start as number) >= 0 && (start as number) < tracks.length
        ? { type: "play", tracks, start: start as number }
        : null;
    }
    case "add": {
      const tracks = parseTracks(value.tracks);
      return tracks ? { type: "add", tracks } : null;
    }
    default:
      return null;
  }
}
