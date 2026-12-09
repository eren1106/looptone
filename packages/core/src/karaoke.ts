// Karaoke: songs played without the singer. audio-separator, a vocal remover the owner installs
// themselves, makes an instrumental of each song on this computer. Nothing is downloaded until the
// owner asks for the model.

/** The model that removes the vocals: an MDX-Net model, about 56 MB, a minute or less per song. */
export const KARAOKE_MODEL = "UVR-MDX-NET-Inst_HQ_4.onnx";
export const KARAOKE_MODEL_MB = 56;

/** Where the model is: not downloaded, on its way, ready to use, or failed to download. */
export type KaraokeModel =
  | { state: "missing" }
  | { state: "downloading"; percent: number }
  | { state: "ready" }
  | { state: "failed"; reason: string };

/** GET /api/karaoke */
export type KaraokeSetup = {
  /** audio-separator is installed: on the PATH, or at LOOPTONE_SEPARATOR. */
  installed: boolean;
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

/** GET /api/karaoke/songs?ids=…, POST /api/karaoke/songs: each song asked about, by id. */
export type KaraokeSongs = Record<string, KaraokeSong>;

/** Karaoke can be turned on: the vocal remover and its model are both here. */
export const karaokeReady = (setup: KaraokeSetup | null): boolean =>
  setup?.installed === true && setup.model.state === "ready";
