// Reads a song's sound for karaoke. A whole song takes a second or two to fetch and decode, so the
// seconds around the spot being heard are read first, on their own.
import { KARAOKE_SAMPLE_RATE } from "@looptone/core";
import { type Stretch, soundFor } from "@looptone/core/mdx";
import { webmIndex } from "./webm";

/** Room for the index of a song an hour long. */
const HEAD_BYTES = 16 * 1024;
/** Opus gets a sound right only after it has decoded this much of what comes before. */
const SETTLE_S = 0.1;
/** Opus counts in packets of this length, and a file's times are rounded to about one of them. */
const PACKET_MS = 20;

/** The sound in a file's bytes, at the model's rate. */
async function decode(bytes: Uint8Array): Promise<Stretch> {
  // Decoding in a context at the model's rate converts the song to that rate.
  const audio = await new OfflineAudioContext(2, 1, KARAOKE_SAMPLE_RATE).decodeAudioData(
    // Decoding takes the bytes away, so it gets its own copy.
    bytes.slice().buffer,
  );
  return {
    from: 0,
    left: audio.getChannelData(0).slice(),
    right: audio.getChannelData(Math.min(1, audio.numberOfChannels - 1)).slice(),
  };
}

const cut = ({ from, left, right }: Stretch, skip: number, end = left.length): Stretch => ({
  from: from + skip,
  left: left.slice(skip, end),
  right: right.slice(skip, end),
});

/** The sound around `at` seconds from a WebM file, or null when the song isn't one. */
async function readAround(url: string, at: number, signal: AbortSignal): Promise<Stretch | null> {
  const read = async (from: number, to: number) => {
    const response = await fetch(url, { signal, headers: { range: `bytes=${from}-${to - 1}` } });
    return response.status === 206 ? new Uint8Array(await response.arrayBuffer()) : null;
  };
  const start = await read(0, HEAD_BYTES);
  const index = start && webmIndex(start);
  if (!index) return null;

  const [from, to] = soundFor(at * KARAOKE_SAMPLE_RATE);
  const msOf = (sample: number) => (sample / KARAOKE_SAMPLE_RATE) * 1000;
  const { clusters, head } = index;
  const first = clusters.findLast((c) => c.ms <= msOf(from) - SETTLE_S * 1000) ?? clusters[0];
  const after = clusters.find((c) => c.ms >= msOf(to));
  if (!first) return null;
  const music = await read(first.byte, after?.byte ?? Number.MAX_SAFE_INTEGER);
  if (!music) return null;

  const bytes = new Uint8Array(head + music.length);
  bytes.set(start.subarray(0, head));
  bytes.set(music, head);
  const sound = await decode(bytes);
  if (first.ms === 0) return sound;
  const packets = Math.floor(first.ms / PACKET_MS);
  const placed = { ...sound, from: (packets * PACKET_MS * KARAOKE_SAMPLE_RATE) / 1000 };
  return cut(placed, SETTLE_S * KARAOKE_SAMPLE_RATE);
}

/** The first part of any other kind of file, up to what is needed at `at` seconds. */
async function readStart(bytes: Uint8Array, at: number, seconds: number): Promise<Stretch | null> {
  const [, to] = soundFor(at * KARAOKE_SAMPLE_RATE);
  // A little more than its share, for the parts of a song that take more bytes than others.
  const share = (to / KARAOKE_SAMPLE_RATE / seconds) * 1.2;
  // Past half of the song this would hardly be quicker than all of it.
  if (!(share < 0.5)) return null;
  const sound = await decode(bytes.subarray(0, Math.floor(bytes.length * share)));
  // The last packet may be cut.
  return cut(sound, 0, Math.max(0, sound.left.length - SETTLE_S * KARAOKE_SAMPLE_RATE));
}

/**
 * Read the song at `url`, which is `seconds` long. `onSound` hears the part around `at` seconds as
 * soon as it is here, if it can be read on its own, and then the whole song.
 */
export async function readSong(
  url: string,
  at: number,
  seconds: number,
  signal: AbortSignal,
  onSound: (sound: Stretch, whole: boolean) => void,
): Promise<void> {
  let done = false;
  // The part only saves time: without it, the whole song is heard first.
  const hearPart = (part: Stretch | null) => {
    if (part && !done && !signal.aborted) onSound(part, false);
    return part !== null;
  };
  const around = readAround(url, at, signal).then(hearPart, () => false);

  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Couldn't load the song.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const whole = decode(bytes);
  whole.catch(() => {});
  if (!(await around)) readStart(bytes, at, seconds).then(hearPart, () => {});
  const song = await whole.catch(() => {
    throw new Error("Couldn't read the song's audio.");
  });
  signal.throwIfAborted();
  done = true;
  onSound(song, true);
}
