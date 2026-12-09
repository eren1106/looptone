import { expect, test } from "bun:test";
import { oggCrc, oggOpus, opusHead, preSkipOf } from "./ogg";

type Page = {
  flags: number;
  granule: number;
  sequence: number;
  packets: Uint8Array[];
  crcOk: boolean;
};

/** Read pages back the way a player does. */
function pages(bytes: Uint8Array): Page[] {
  const out: Page[] = [];
  let at = 0;
  while (at < bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + at);
    expect(new TextDecoder().decode(bytes.subarray(at, at + 4))).toBe("OggS");
    const count = bytes[at + 26] as number;
    const lacing = bytes.subarray(at + 27, at + 27 + count);
    const size = 27 + count + lacing.reduce((n, l) => n + l, 0);
    const copy = bytes.slice(at, at + size);
    new DataView(copy.buffer).setUint32(22, 0, true);
    const packets: Uint8Array[] = [];
    let body = at + 27 + count;
    let length = 0;
    for (const l of lacing) {
      length += l;
      if (l < 255) {
        packets.push(bytes.subarray(body, body + length));
        body += length;
        length = 0;
      }
    }
    out.push({
      flags: bytes[at + 5] as number,
      granule: Number(view.getBigInt64(6, true)),
      sequence: view.getUint32(18, true),
      packets,
      crcOk: oggCrc(copy) === view.getUint32(22, true),
    });
    at += size;
  }
  return out;
}

const packet = (size: number, fill: number) => ({
  data: new Uint8Array(size).fill(fill),
  samples: 960,
});

test("the CRC is Ogg's", () => {
  // The CRC-32/MPEG-2 check value without its initial 0xFFFFFFFF: Ogg starts at zero.
  expect(oggCrc(new TextEncoder().encode("123456789"))).toBe(0x89a1897f);
});

test("a file has the two headers, then the packets with their end time", async () => {
  const packets = Array.from({ length: 300 }, (_, i) => packet(i === 7 ? 600 : 100, i % 256));
  const blob = oggOpus(packets, { channels: 2, preSkip: 312, inputRate: 44_100, length: 287_000 });
  expect(blob.type).toBe("audio/ogg");
  const read = pages(new Uint8Array(await blob.arrayBuffer()));

  expect(read.every((p) => p.crcOk)).toBe(true);
  expect(read.map((p) => p.sequence)).toEqual(read.map((_, i) => i));
  expect(read[0]?.flags).toBe(0x02);
  expect(read[0]?.packets[0]).toEqual(opusHead(2, 312, 44_100));
  expect(new TextDecoder().decode(read[1]?.packets[0]?.subarray(0, 8))).toBe("OpusTags");

  const audio = read.slice(2);
  expect(audio.flatMap((p) => p.packets)).toEqual(packets.map((p) => p.data));
  expect(audio.at(-1)?.flags).toBe(0x04);
  // The end is trimmed to the song's length; the pages before end where their packets do.
  expect(audio.at(-1)?.granule).toBe(312 + 287_000);
  const first = audio[0] as Page;
  expect(first.granule).toBe(first.packets.length * 960);
});

test("the encoder's delay comes from its OpusHead, else Opus's usual", () => {
  expect(preSkipOf(opusHead(2, 120, 48_000))).toBe(120);
  expect(preSkipOf(undefined)).toBe(312);
});
