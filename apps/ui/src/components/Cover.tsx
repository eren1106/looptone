import { useState } from "react";

/** Flat tiles for covers with no artwork, picked from the same muted set as the designs. */
const TILES = ["#1E3A5F", "#6D28D9", "#0F766E", "#9A3412", "#3F4F3A", "#8B5E3C", "#9D174D"];

function tileFor(seed: string): string {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) | 0;
  return TILES[Math.abs(hash) % TILES.length] as string;
}

type Props = {
  src: string;
  /** Picks the tile colour when there is no artwork. */
  seed: string;
  /** Pixels. Without it the cover fills its container's width. */
  size?: number;
  radius?: number | string;
};

/** Album artwork, or a flat colour tile when there is none or it fails to load. */
export function Cover({ src, seed, size, radius = 6 }: Props) {
  const [failed, setFailed] = useState<string | null>(null);
  const className = size ? "cover" : "cover cover-fill";
  const style = size
    ? { width: size, height: size, borderRadius: radius }
    : { borderRadius: radius };
  if (!src || failed === src)
    return <span className={className} style={{ ...style, background: tileFor(seed) }} />;
  return (
    <img
      className={className}
      style={style}
      src={src}
      alt=""
      loading="lazy"
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => setFailed(src)}
    />
  );
}
