// Karaoke: songs played without the singer, or with less of them. The page takes the singer out on
// the computer's graphics card with an MDX-Net model (mdx.ts) while the song plays, and the server
// keeps the models and the instrumentals made.
// Nothing is downloaded until the owner asks for a model.
import type { Track, TrackId } from "./types";

/** The voices karaoke takes out: all of them, or the lead singer's, which keeps the backing vocals. */
export const KARAOKE_VOICES = ["all", "lead"] as const;
export type KaraokeVoices = (typeof KARAOKE_VOICES)[number];

/** Where Ultimate Vocal Remover publishes its models. */
const MODELS = "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models";
/** The model for each, its size, and the fingerprint of the file Looptone was built on. */
export const KARAOKE_MODELS: Readonly<
  Record<KaraokeVoices, { url: string; sha256: string; mb: number }>
> = {
  all: {
    url: `${MODELS}/UVR-MDX-NET-Inst_HQ_4.onnx`,
    sha256: "3c4b5b9b05090fdf238f38ba5046813982d50e2a652e9cb3324ea79720c3c9c8",
    mb: 56,
  },
  lead: {
    url: `${MODELS}/UVR_MDXNET_KARA_2.onnx`,
    sha256: "bf32e15105a09c0f7dddd2b67346146334d6f3ecb399ed7638eba2ab07cbf5f4",
    mb: 53,
  },
};
/** The models hear and give back sound at this rate. */
export const KARAOKE_SAMPLE_RATE = 44_100;

/** Where a model is: not downloaded, on its way, ready to use, or failed to download. */
export type KaraokeModel =
  | { state: "missing" }
  | { state: "downloading"; percent: number }
  | { state: "ready" }
  | { state: "failed"; reason: string };

/** GET /api/karaoke: each model, the instrumentals made with it, and the space those take. */
export type KaraokeSetup = Record<
  KaraokeVoices,
  { model: KaraokeModel; songs: number; bytes: number }
>;

/** GET /api/karaoke/made: an instrumental made so far, the newest first. */
export type KaraokeMade = {
  id: TrackId;
  /** The voices that were taken out. */
  voices: KaraokeVoices;
  /** The song it was made from, or null for one made before Looptone kept song names. */
  track: Track | null;
  bytes: number;
  /** When it was made, in ms since 1970. */
  madeAt: number;
};

/** GET /api/karaoke/songs?ids=…: for each song asked about, the voices it was already made without. */
export type KaraokeSongs = Record<string, KaraokeVoices[]>;

/** What karaoke takes out when `wanted` was asked for: the other voices when only their model is here. */
export function karaokeVoices(
  setup: KaraokeSetup | null,
  wanted: KaraokeVoices,
): KaraokeVoices | null {
  const ready = (voices: KaraokeVoices) => setup?.[voices].model.state === "ready";
  return ready(wanted) ? wanted : (KARAOKE_VOICES.find(ready) ?? null);
}
