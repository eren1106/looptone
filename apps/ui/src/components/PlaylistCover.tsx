import { Cover } from "./Cover";
import { DownloadIcon, FolderIcon, HeartIcon, NoteIcon } from "./Icons";

type Props = {
  covers: readonly string[];
  /** How many songs the playlist has: an empty one shows a note instead of a tile. */
  songs: number;
  /** Picks the tile colour when no song has artwork. */
  seed: string;
  /** Pixels. Without it the cover fills its container's width. */
  size?: number;
  radius?: number;
};

const box = (size: number | undefined, radius: number) =>
  size ? { width: size, height: size, borderRadius: radius } : { borderRadius: radius };
const fill = (size: number | undefined) => (size ? "" : " pl-cover-fill");

/** A playlist's cover: four artworks once it has four different ones, else the first. */
export function PlaylistCover({ covers, songs, seed, size, radius = 6 }: Props) {
  const style = box(size, radius);
  if (covers.length >= 4)
    return (
      <span className={`pl-cover pl-cover-grid${fill(size)}`} style={style}>
        {covers.slice(0, 4).map((src) => (
          <Cover key={src} src={src} seed={seed} radius={0} />
        ))}
      </span>
    );
  if (songs > 0)
    return <Cover src={covers[0] ?? ""} seed={seed} radius={radius} {...(size ? { size } : {})} />;
  return (
    <span className={`pl-cover pl-cover-empty${fill(size)}`} style={style}>
      <NoteIcon size={size ? Math.max(18, Math.round(size * 0.28)) : 48} />
    </span>
  );
}

/** Liked songs: a red heart on a dark tile. Red marks liked songs and nothing else. */
export function LikedCover({ size, radius = 6 }: { size?: number; radius?: number }) {
  return (
    <span className={`pl-cover pl-cover-liked${fill(size)}`} style={box(size, radius)}>
      <HeartIcon filled size={size ? Math.max(18, Math.round(size * 0.36)) : 56} />
    </span>
  );
}

/** Downloaded songs: a white download arrow on a dark tile. */
export function DownloadedCover({ size, radius = 6 }: { size?: number; radius?: number }) {
  return (
    <span className={`pl-cover pl-cover-icon${fill(size)}`} style={box(size, radius)}>
      <DownloadIcon size={size ? Math.max(18, Math.round(size * 0.36)) : 56} />
    </span>
  );
}

/** Songs from the user's music folders: a white folder on a dark tile. */
export function LocalCover({ size, radius = 6 }: { size?: number; radius?: number }) {
  return (
    <span className={`pl-cover pl-cover-icon${fill(size)}`} style={box(size, radius)}>
      <FolderIcon size={size ? Math.max(18, Math.round(size * 0.36)) : 56} />
    </span>
  );
}
