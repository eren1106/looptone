// Serve a song file on this computer the way the audio element needs it: with its content type and
// byte ranges, so that it can start at once and seek.
import { extname } from "node:path";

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

/** The file at `path`, or the part `range` asks for. Null when the file is not there. */
export async function serveFile(path: string, range: string | undefined): Promise<Response | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  const size = file.size;
  const headers: Record<string, string> = {
    "content-type": audioType(path),
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  };
  if (!range) return new Response(file, { headers: { ...headers, "content-length": `${size}` } });
  const part = parseRange(range, size);
  if (!part)
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  return new Response(file.slice(part.start, part.end + 1), {
    status: 206,
    headers: {
      ...headers,
      "content-range": `bytes ${part.start}-${part.end}/${size}`,
      "content-length": `${part.end - part.start + 1}`,
    },
  });
}
