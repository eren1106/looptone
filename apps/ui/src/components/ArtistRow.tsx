import type { ArtistSummary } from "@looptone/core";
import { Cover } from "./Cover";

/** Round artist photos with names, each opening the artist's page. */
export function ArtistRow({
  artists,
  onOpen,
}: {
  artists: readonly ArtistSummary[];
  onOpen: (id: string) => void;
}) {
  return (
    <div className="artist-row">
      {artists.map((artist) => (
        <button
          key={artist.id}
          type="button"
          className="artist-tile"
          onClick={() => onOpen(artist.id)}
        >
          <Cover src={artist.artworkUrl} seed={artist.id} size={132} radius="50%" />
          <span className="card-title">{artist.name}</span>
        </button>
      ))}
    </div>
  );
}
