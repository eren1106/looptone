// Serve a song file on this computer the way the audio element needs it: with its content type and
// byte ranges, so that it can start at once and seek.
import { createReadStream, createWriteStream, openSync } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";

/** Audio files Looptone plays, by extension: local music and what yt-dlp saves. */
export const AUDIO_TYPES: Readonly<Record<string, string>> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".oga": "audio/ogg",
  ".webm": "audio/webm",
  ".wav": "audio/wav",
};

export const audioType = (path: string): string =>
  AUDIO_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";

/**
 * The bytes a Range header asks for, as inclusive offsets, or null when it asks for none of the file.
 * Only the first range of a list counts: an audio element asks for one.
 */
export function parseRange(header: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)/.exec(header.trim());
  if (!match || size === 0) return null;
  const [, from = "", to = ""] = match;
  if (from === "" && to === "") return null;
  if (from === "") {
    const suffix = Number(to);
    return suffix > 0 ? { start: Math.max(0, size - suffix), end: size - 1 } : null;
  }
  const start = Number(from);
  const end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  return start < size && start <= end ? { start, end } : null;
}

/** The size of the file at `path`, or null when there is no file there. */
async function sizeOf(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

/**
 * The bytes `start` to `end` (inclusive) of the file at `path`, or all of it, as a response body.
 * Bun's own file object on Bun, which sends the file without copying it; a stream on Node.
 */
function fileBody(
  path: string,
  part?: { start: number; end: number },
): Blob | ReadableStream<Uint8Array> {
  if (process.versions.bun) {
    const file = Bun.file(path);
    return part ? file.slice(part.start, part.end + 1) : file;
  }
  return Readable.toWeb(createReadStream(path, part)) as ReadableStream<Uint8Array>;
}

/** The file at `path`, or the part `range` asks for. Null when the file is not there. */
export async function serveFile(path: string, range: string | undefined): Promise<Response | null> {
  const size = await sizeOf(path);
  if (size === null) return null;
  const headers: Record<string, string> = {
    "content-type": audioType(path),
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  };
  if (!range)
    return new Response(fileBody(path), { headers: { ...headers, "content-length": `${size}` } });
  const part = parseRange(range, size);
  if (!part)
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  return new Response(fileBody(path, part), {
    status: 206,
    headers: {
      ...headers,
      "content-range": `bytes ${part.start}-${part.end}/${size}`,
      "content-length": `${part.end - part.start + 1}`,
    },
  });
}

/** Types of the files in the UI build. Bun works them out itself; Node needs them spelled out. */
const UI_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

/** A whole file of the UI build with its content type, or null when there is no file there. */
export async function staticFile(path: string): Promise<Response | null> {
  const size = await sizeOf(path);
  if (size === null) return null;
  if (process.versions.bun) return new Response(Bun.file(path));
  const type = UI_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  return new Response(fileBody(path), {
    headers: { "content-type": type, "content-length": `${size}` },
  });
}

/**
 * Write a file chunk by chunk, waiting whenever the disk falls behind. The file is created at
 * once, so a folder removed later fails the next write instead of a stray error after the fact.
 */
export function fileWriter(path: string) {
  const out = createWriteStream(path, { fd: openSync(path, "w") });
  let failure: Error | null = null;
  out.on("error", (e) => {
    failure = e;
  });
  return {
    async write(chunk: Uint8Array): Promise<void> {
      if (failure) throw failure;
      if (out.write(chunk)) return;
      await new Promise<void>((resolve, reject) => {
        out.once("drain", resolve);
        out.once("error", reject);
      });
    },
    async end(): Promise<void> {
      out.end();
      await finished(out);
    },
  };
}
