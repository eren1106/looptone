import { Cover } from "./Cover";
import { HeartIcon, NoteIcon } from "./Icons";

type Props = {
  covers: readonly string[];
  /** How many songs the playlist has: an empty one shows a note instead of a tile. */
  songs: number;
  /** Picks the tile colour when no song has artwork. */
  seed: string;
  size: number;
  radius?: number;
};

/** A playlist's cover: four artworks once it has four different ones, else the first. */
export function PlaylistCover({ covers, songs, seed, size, radius = 6 }: Props) {
  const style = { width: size, height: size, borderRadius: radius };
  if (covers.length >= 4)
    return (
      <span className="pl-cover pl-cover-grid" style={style}>
        {covers.slice(0, 4).map((src) => (
          <Cover key={src} src={src} seed={seed} radius={0} />
        ))}
      </span>
    );
  if (songs > 0) return <Cover src={covers[0] ?? ""} seed={seed} size={size} radius={radius} />;
  return (
    <span className="pl-cover pl-cover-empty" style={style}>
      <NoteIcon size={Math.max(18, Math.round(size * 0.28))} />
    </span>
  );
}

/** Liked songs: a red heart on a dark tile. Red marks liked songs and nothing else. */
export function LikedCover({ size, radius = 6 }: { size: number; radius?: number }) {
  return (
    <span
      className="pl-cover pl-cover-liked"
      style={{ width: size, height: size, borderRadius: radius }}
    >
      <HeartIcon filled size={Math.max(18, Math.round(size * 0.36))} />
    </span>
  );
}
