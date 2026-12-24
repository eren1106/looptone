// Karaoke's audio worklet: plays the song from memory with its singer turned down, on the audio
// thread so that nothing the page does can make it stutter. The page says where the song is, and
// karaoke's worker sends the sound straight here.
import { KARAOKE_SAMPLE_RATE } from "@looptone/core";
import { type Tape, TapePlayer } from "./tape";

// The audio worklet's own names, which TypeScript's DOM types leave out.
declare const sampleRate: number;
declare const currentTime: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

/** From the page. `at` is where the song was, in seconds, when the audio clock showed `time`. */
export type FromPage =
  | { type: "sound"; port: MessagePort }
  | { type: "play"; at: number; time: number }
  | { type: "pause" }
  | { type: "singer"; level: number }
  | { type: "close" };

/** From karaoke's worker. */
export type FromWorkerToPlayer =
  | { type: "tape"; tape: Tape; shift: number }
  | { type: "music"; from: number; left: Int16Array; right: Int16Array };

const BLOCK = 128;

class KaraokePlayer extends AudioWorkletProcessor {
  private readonly player = new TapePlayer(KARAOKE_SAMPLE_RATE, sampleRate, BLOCK);
  private open = true;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<FromPage>) => {
      if (data.type === "play") this.player.play(data.at + currentTime - data.time);
      else if (data.type === "pause") this.player.pause();
      else if (data.type === "singer") this.player.setSinger(data.level);
      else if (data.type === "close") this.open = false;
      else
        data.port.onmessage = ({ data: sound }: MessageEvent<FromWorkerToPlayer>) => {
          if (sound.type === "tape") this.player.load(sound.tape, sound.shift);
          else this.player.add(sound.from, sound.left, sound.right);
        };
    };
  }

  process(_inputs: unknown, outputs: Float32Array[][]): boolean {
    const [left, right] = outputs[0] ?? [];
    if (left && right) this.player.render(left, right);
    return this.open;
  }
}

registerProcessor("karaoke", KaraokePlayer);
