import type { Track } from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { AlbumCard } from "../components/AlbumCard";
import { Cover } from "../components/Cover";
import { MoreIcon } from "../components/Icons";
import { ListPlayButton } from "../components/ListActions";
import { Menu } from "../components/Menu";
import { LoadError, Loading } from "../components/Status";
import { TrackList } from "../components/TrackList";
import type { CurrentSong } from "../player/nowPlaying";
import { RadioItem } from "../player/radio";
import type { Player } from "../player/usePlayer";
import { queries } from "../queries";
import type { Route } from "../route";

type Props = {
  id: string;
  player: Player;
  nowPlaying: CurrentSong | null;
  onPlay: (tracks: readonly Track[], start: number) => void;
  onNavigate: (route: Route) => void;
};

export function ArtistScreen({ id, player, nowPlaying, onPlay, onNavigate }: Props) {
  const load = useQuery(queries.artist(id));
  if (load.isError && !load.data)
    return <LoadError what="this artist" error={load.error} onRetry={() => load.refetch()} />;
  if (!load.data) return <Loading />;
  const artist = load.data;
  const songs = artist.topSongs;
  return (
    <>
      <header className="detail-head">
        <Cover src={artist.artworkUrl} seed={artist.id} size={200} radius="50%" />
        <div className="detail-text">
          <span className="detail-kind">Artist</span>
          <h1 className="detail-title">{artist.name}</h1>
        </div>
      </header>
      <section className="detail-body" aria-labelledby="top-songs">
        <div className="list-actions">
          <ListPlayButton player={player} tracks={songs} name={artist.name} />
          <Menu
            label={`More options for ${artist.name}`}
            className="icon-btn"
            icon={<MoreIcon />}
            menuLabel={`${artist.name} options`}
            width={220}
          >
            {(close) => (
              <RadioItem
                source={{ from: "artist", id: artist.id, name: artist.name }}
                close={close}
              />
            )}
          </Menu>
        </div>
        <h2 id="top-songs" className="section-title">
          Top songs
        </h2>
        {songs.length > 0 ? (
          <TrackList tracks={songs} nowPlaying={nowPlaying} onPlay={(i) => onPlay(songs, i)} />
        ) : (
          <p className="muted">No songs from this artist yet.</p>
        )}
      </section>
      {artist.albums.length > 0 && (
        <section className="section" aria-labelledby="albums">
          <h2 id="albums" className="section-title">
            Albums and singles
          </h2>
          <div className="card-grid">
            {artist.albums.map((album) => (
              <AlbumCard
                key={album.id}
                album={album}
                onOpen={() => onNavigate({ name: "album", id: album.id })}
              />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
