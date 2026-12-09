// Karaoke: songs played without the singer. The page removes the vocals on the computer's graphics
// card with an MDX-Net model (mdx.ts), and the server keeps the model and the instrumentals made.
// Nothing is downloaded until the owner asks for the model.
import type { Track, TrackId } from "./types";

/** The model that removes the vocals: about 56 MB, well under a minute per song. */
export const KARAOKE_MODEL = "UVR-MDX-NET-Inst_HQ_4.onnx";
export const KARAOKE_MODEL_MB = 56;
/** The model hears and gives back sound at this rate. */
export const KARAOKE_SAMPLE_RATE = 44_100;
/** Where Ultimate Vocal Remover publishes it, and the fingerprint of the file Looptone was built on. */
export const KARAOKE_MODEL_URL =
  "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_4.onnx";
export const KARAOKE_MODEL_SHA256 =
  "3c4b5b9b05090fdf238f38ba5046813982d50e2a652e9cb3324ea79720c3c9c8";

/** Where the model is: not downloaded, on its way, ready to use, or failed to download. */
export type KaraokeModel =
  | { state: "missing" }
  | { state: "downloading"; percent: number }
  | { state: "ready" }
  | { state: "failed"; reason: string };

/** GET /api/karaoke */
export type KaraokeSetup = {
  model: KaraokeModel;
  /** Instrumentals made so far, and the space they take. */
  songs: number;
  bytes: number;
};

/** One song's instrumental: made, waiting its turn, being made, or failed. */
export type KaraokeSong =
  | { state: "ready" }
  | { state: "queued" }
  | { state: "working"; percent: number }
  | { state: "failed"; reason: string };

/** GET /api/karaoke/made: an instrumental made so far, the newest first. */
export type KaraokeMade = {
  id: TrackId;
  /** The song it was made from, or null for one made before Looptone kept song names. */
  track: Track | null;
  bytes: number;
  /** When it was made, in ms since 1970. */
  madeAt: number;
};

/** Each song asked about, by id. GET /api/karaoke/songs?ids=… gives only the ready ones. */
export type KaraokeSongs = Record<string, KaraokeSong>;

/** The model is downloaded. */
export const karaokeReady = (setup: KaraokeSetup | null): boolean => setup?.model.state === "ready";
