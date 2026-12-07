// Karaoke mode by centre-channel cancellation. A singer is almost always mixed dead centre, the
// same in the left and right channels, so the left minus the right cancels the voice. The bass and
// kick sit in the centre too, so the lows of the original are kept and only the rest cancelled.

/** Below this the original plays as it is: the bass and kick, and little of a voice. */
export const KARAOKE_CROSSOVER_HZ = 120;
/**
 * A filter's Q in dB, 1/√2 as a ratio: no bump at the crossover, where the default Q turns the
 * bass up by ~2 dB. Two in a row cut steeply and still keep the lows flat.
 */
const FLAT_Q_DB = 20 * Math.log10(Math.SQRT1_2);

export type Karaoke = {
  readonly input: AudioNode;
  readonly output: AudioNode;
  /** The original sound, which plays when karaoke is off. */
  readonly dry: GainNode;
  /** The sound with the voice cancelled, which plays when it is on. */
  readonly wet: GainNode;
};

/** input → original, or (left − right above the crossover) + (both below it) → output. */
export function buildKaraoke(ctx: BaseAudioContext): Karaoke {
  /** Two filters in a row: one alone would let the voice leak into the lows. */
  const filter = (type: BiquadFilterType) => {
    const [a, b] = [0, 1].map(() => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = KARAOKE_CROSSOVER_HZ;
      f.Q.value = FLAT_Q_DB;
      return f;
    }) as [BiquadFilterNode, BiquadFilterNode];
    a.connect(b);
    return { in: a, out: b };
  };
  const gain = (value: number) => {
    const g = ctx.createGain();
    g.gain.value = value;
    return g;
  };
  const input = gain(1);
  const output = gain(1);
  const dry = gain(1);
  const wet = gain(0);
  input.connect(dry).connect(output);
  wet.connect(output);

  // left − right: one mono signal, played in both speakers.
  const split = ctx.createChannelSplitter(2);
  const left = gain(1);
  const right = gain(-1);
  const side = filter("highpass");
  input.connect(split);
  split.connect(left, 0);
  split.connect(right, 1);
  left.connect(side.in);
  right.connect(side.in);
  side.out.connect(wet);

  const lows = filter("lowpass");
  input.connect(lows.in);
  lows.out.connect(wet);

  return { input, output, dry, wet };
}
