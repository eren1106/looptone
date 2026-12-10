// Ogg Opus files (RFC 7845) from the packets the browser's Opus encoder (WebCodecs) gives out.
// The encoder gives bare packets; a file needs them in Ogg pages behind two header packets.

/** Opus always counts time at 48 kHz, whatever the input's rate. */
const GRANULE_RATE = 48_000;

/** How karaoke songs are encoded: stereo Opus at the model's rate, 160 kbps. */
export const OPUS_CONFIG = {
  codec: "opus",
  sampleRate: 44_100,
  numberOfChannels: 2,
  bitrate: 160_000,
} as const;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let b = 0; b < 8; b++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    table[i] = r >>> 0;
  }
  return table;
})();

/** Ogg's CRC-32: polynomial 0x04c11db7, not reflected, starting at zero. */
export function oggCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes)
    crc = ((crc << 8) ^ (CRC_TABLE[((crc >>> 24) ^ byte) & 0xff] as number)) >>> 0;
  return crc;
}

/** The identification header. `preSkip` is the encoder's delay, in 48 kHz samples. */
export function opusHead(channels: number, preSkip: number, inputRate: number): Uint8Array {
  const head = new Uint8Array(19);
  const view = new DataView(head.buffer);
  head.set(new TextEncoder().encode("OpusHead"));
  head[8] = 1; // version
  head[9] = channels;
  view.setUint16(10, preSkip, true);
  view.setUint32(12, inputRate, true);
  // Output gain 0, channel mapping family 0 (mono or stereo).
  return head;
}

function opusTags(): Uint8Array {
  const vendor = new TextEncoder().encode("Looptone");
  const tags = new Uint8Array(8 + 4 + vendor.length + 4);
  const view = new DataView(tags.buffer);
  tags.set(new TextEncoder().encode("OpusTags"));
  view.setUint32(8, vendor.length, true);
  tags.set(vendor, 12);
  // No user comments: the count stays 0.
  return tags;
}

/** The encoder's delay from the OpusHead it may give as its decoder description, else Opus's usual 312. */
export function preSkipOf(description: Uint8Array | undefined): number {
  if (description && description.length >= 12) {
    const magic = new TextDecoder().decode(description.subarray(0, 8));
    if (magic === "OpusHead")
      return new DataView(description.buffer, description.byteOffset).getUint16(10, true);
  }
  return 312;
}

type Packet = { data: Uint8Array /** Length in 48 kHz samples. */; samples: number };

/**
 * An Ogg Opus file of `packets`. `length` is the song's true length in 48 kHz samples: the last
 * page says where it ends, so a player drops the encoder's padding after it.
 */
export function oggOpus(
  packets: Packet[],
  options: { channels: number; preSkip: number; inputRate: number; length: number },
): Blob {
  const serial = 0x4c4f4f50; // any number; "LOOP"
  const pages: Uint8Array[] = [];
  let sequence = 0;

  function page(segments: Uint8Array[], granule: number, flags: number): void {
    const lacing: number[] = [];
    for (const s of segments) {
      for (let left = s.length; ; left -= 255) {
        lacing.push(Math.min(left, 255));
        if (left < 255) break;
      }
    }
    const body = segments.reduce((n, s) => n + s.length, 0);
    const out = new Uint8Array(27 + lacing.length + body);
    const view = new DataView(out.buffer);
    out.set(new TextEncoder().encode("OggS"));
    out[5] = flags;
    view.setBigInt64(6, BigInt(granule), true);
    view.setUint32(14, serial, true);
    view.setUint32(18, sequence++, true);
    out[26] = lacing.length;
    out.set(lacing, 27);
    let at = 27 + lacing.length;
    for (const s of segments) {
      out.set(s, at);
      at += s.length;
    }
    view.setUint32(22, oggCrc(out), true);
    pages.push(out);
  }

  const lacingOf = (p: Packet) => Math.floor(p.data.length / 255) + 1;
  page([opusHead(options.channels, options.preSkip, options.inputRate)], 0, 0x02);
  page([opusTags()], 0, 0);

  const end = options.preSkip + options.length;
  let granule = 0;
  let batch: Uint8Array[] = [];
  let lacing = 0;
  packets.forEach((p, i) => {
    // A page holds at most 255 lacing values; start a new one before that runs out.
    if (lacing + lacingOf(p) > 255) {
      page(batch, Math.min(granule, end), 0);
      batch = [];
      lacing = 0;
    }
    batch.push(p.data);
    lacing += lacingOf(p);
    granule += p.samples;
    if (i === packets.length - 1) page(batch, Math.min(granule, end), 0x04);
  });
  if (packets.length === 0) page([], end, 0x04);
  return new Blob(pages as BlobPart[], { type: "audio/ogg" });
}

/** A chunk's length in 48 kHz samples, from its duration in microseconds. */
export const granulesOf = (microseconds: number) => Math.round((microseconds * GRANULE_RATE) / 1e6);
