import type { Track } from "@looptone/core";
import { artistNames } from "../format";
import { carry } from "../player/carry";
import { AlbumMenu, useAlbumSongs } from "./AlbumMenu";
import { Cover } from "./Cover";
import { onRow } from "./SongTable";

type Props = {
  album: NonNullable<Track["album"]>;
  /** A song of the album: its cover and artists stand for the album's. */
  track: Track;
  onOpen: () => void;
};

/** An album among song tiles. It opens the album, so it has no play button. */
export function AlbumTile({ album, track, onOpen }: Props) {
  const songs = useAlbumSongs(album.id);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the tile is a shortcut for its cover's button, which keys reach
    // biome-ignore lint/a11y/noStaticElementInteractions: see above
    <div
      className="tile"
      {...carry(songs, album.name)}
      onClick={(e) => {
        if (onRow(e)) onOpen();
      }}
    >
      <button type="button" aria-label={`Open ${album.name}`} onClick={onOpen}>
        <Cover src={track.artworkUrl} seed={album.id} size={64} radius={0} />
      </button>
      <span className="track-text grow">
        <span className="tile-title ellipsis">{album.name}</span>
        <span className="track-artist ellipsis">Album · {artistNames(track)}</span>
      </span>
      <AlbumMenu id={album.id} title={album.name} />
    </div>
  );
}
