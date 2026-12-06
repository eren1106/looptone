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

/** A song waiting in the player's queue, and the device that added it: null for the player's own. */
export type QueuedSong = { track: Track; addedBy: string | null };

/** The player plays the music; remotes show what plays and send it commands. */
export type Role = "player" | "remote";

/** Device → server over the WebSocket at /ws. "hello" comes first and names the device. */
export type ClientMessage =
  | { type: "hello"; role: Role; name: string }
  /** Player only: what plays now. */
  | { type: "playback"; playback: Playback }
  /** Player only: the songs that play next. */
  | { type: "queue"; upNext: QueuedSong[] }
  /** Remote only: forwarded to the player. */
  | { type: "command"; command: PlayerCommand };

/** Server → device over the WebSocket. */
export type ServerMessage =
  /** Who is connected. `player` is null when no device plays the music. */
  | { type: "room"; player: string | null; remotes: string[] }
  | { type: "playback"; playback: Playback }
  | { type: "queue"; upNext: QueuedSong[] }
  /** To the player: a remote asked for this. `from` names the remote. */
  | { type: "command"; command: PlayerCommand; from: string }
  /** To a player: another device took over playing. */
  | { type: "replaced" };

/** Device names show in lists; a long one is cut. */
const MAX_NAME = 40;
const MAX_QUEUE = 100;

function parsePlayback(v: unknown): Playback | null {
  if (!isRecord(v)) return null;
  const track = v.track === null ? null : parseTrack(v.track);
  if (track === null && v.track !== null) return null;
  const { playing, positionMs, durationMs, volume } = v;
  if (typeof playing !== "boolean" || !isMs(positionMs) || !isMs(durationMs)) return null;
  if (!isMs(volume) || volume > 1) return null;
  return { track, playing, positionMs, durationMs, volume };
}

function parseQueued(v: unknown): QueuedSong | null {
  if (!isRecord(v)) return null;
  const track = parseTrack(v.track);
  const { addedBy } = v;
  if (!track || !(addedBy === null || typeof addedBy === "string")) return null;
  return { track, addedBy: addedBy === null ? null : addedBy.slice(0, MAX_NAME) };
}

/** Parse a message a device sent. Returns null when its shape is wrong. */
export function parseClientMessage(text: string): ClientMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(v)) return null;
  switch (v.type) {
    case "hello": {
      const { role, name } = v;
      if ((role !== "player" && role !== "remote") || typeof name !== "string") return null;
      return { type: "hello", role, name: name.trim().slice(0, MAX_NAME) || "A device" };
    }
    case "playback": {
      const playback = parsePlayback(v.playback);
      return playback && { type: "playback", playback };
    }
    case "queue": {
      if (!Array.isArray(v.upNext) || v.upNext.length > MAX_QUEUE) return null;
      const upNext = v.upNext.map(parseQueued);
      return upNext.every((s) => s !== null)
        ? { type: "queue", upNext: upNext as QueuedSong[] }
        : null;
    }
    case "command": {
      const command = parseCommand(v.command);
      return command && { type: "command", command };
    }
    default:
      return null;
  }
}

/** Home network access, as the desktop's Home network panel shows it. */
export type HomeNetwork = {
  /** Phones and other computers on the home network may connect. Off unless the owner turns it on. */
  on: boolean;
  /** Where a phone opens Looptone: this computer's home network addresses. Empty while off. */
  urls: string[];
  /** The code a new device enters once to pair, as digits. Null while off. */
  code: string | null;
  /** The names of the remotes connected now. */
  devices: string[];
};
