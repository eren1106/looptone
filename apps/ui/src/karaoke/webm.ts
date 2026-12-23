// Finds where the seconds of a WebM file are, so that a few of them can be read without the rest.
// YouTube puts the file's index (Cues) before the music, which comes in clusters of about 10 s.

const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TIMECODE_SCALE = 0x2ad7b1;
const CUES = 0x1c53bb6b;
const CUE_POINT = 0xbb;
const CUE_TIME = 0xb3;
const CUE_TRACK = 0xb7;
const CUE_POSITION = 0xf1;

export type WebmIndex = {
  /** Every byte before this describes the file, and must come before any cluster read alone. */
  readonly head: number;
  /** Where each cluster starts, in the file and in the song. */
  readonly clusters: readonly { readonly byte: number; readonly ms: number }[];
};

type Element = { id: number; data: number; end: number };

/** The elements from byte `at` to `end`. One cut off by the end of `bytes` is the last. */
function* elements(bytes: Uint8Array, at: number, end: number): Generator<Element> {
  /** A number that starts with its own length: an element's id keeps the length's bits. */
  const read = (keep: boolean): number | null => {
    const first = bytes[at];
    if (!first) return null;
    const length = Math.clz32(first) - 23;
    if (at + length > bytes.length) return null;
    let value = keep ? first : first & (0xff >> length);
    for (let i = 1; i < length; i++) value = value * 256 + (bytes[at + i] as number);
    at += length;
    return value;
  };
  while (at < Math.min(end, bytes.length)) {
    const id = read(true);
    const size = id === null ? null : read(false);
    if (id === null || size === null) return;
    yield { id, data: at, end: Math.min(end, at + size) };
    at += size;
  }
}

/** The index of a WebM file from its first bytes, or null when it isn't all there. */
export function webmIndex(bytes: Uint8Array): WebmIndex | null {
  const number = ({ data, end }: Element) =>
    bytes.subarray(data, end).reduce((n, byte) => n * 256 + byte, 0);
  const file = elements(bytes, 0, Number.POSITIVE_INFINITY);
  // The EBML header comes first, then the one segment that holds everything.
  file.next();
  const segment = file.next().value as Element | undefined;
  if (segment?.id !== SEGMENT) return null;

  /** Times are in this many nanoseconds: a millisecond unless the file says otherwise. */
  let scale = 1e6;
  for (const part of elements(bytes, segment.data, segment.end)) {
    if (part.end > bytes.length) return null;
    if (part.id === INFO)
      for (const field of elements(bytes, part.data, part.end))
        if (field.id === TIMECODE_SCALE) scale = number(field);
    if (part.id !== CUES) continue;

    const clusters: { byte: number; ms: number }[] = [];
    for (const cue of elements(bytes, part.data, part.end)) {
      if (cue.id !== CUE_POINT) continue;
      let ms: number | null = null;
      let byte: number | null = null;
      for (const field of elements(bytes, cue.data, cue.end)) {
        if (field.id === CUE_TIME) ms = (number(field) * scale) / 1e6;
        if (field.id === CUE_TRACK)
          for (const place of elements(bytes, field.data, field.end))
            if (place.id === CUE_POSITION) byte = segment.data + number(place);
      }
      if (ms !== null && byte !== null) clusters.push({ ms, byte });
    }
    const head = clusters[0]?.byte;
    return head !== undefined && head <= bytes.length ? { head, clusters } : null;
  }
  return null;
}
