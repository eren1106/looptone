import type { Track } from "./types";

/** A listen that stops before this, short of the end, is a skip: it counts as no play. */
export const SKIP_MS = 30_000;

/** A suggested song and the line that says why it is there. */
export type Suggestion = { track: Track; why: string };
