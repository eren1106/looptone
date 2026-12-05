import type { Track, TrackId } from "@looptone/core";
import { getArtist } from "../api";
import { AlbumCard } from "../components/AlbumCard";
import { Cover } from "../components/Cover";
import { PlayButton } from "../components/PlayButton";
import { LoadError, Loading } from "../components/Status";
import { TrackList } from "../components/TrackList";
import type { Route } from "../route";
import { useLoad } from "../useLoad";

type Props = {
  id: string;
  nowPlaying: TrackId | null;
  onPlay: (tracks: readonly Track[], start: number) => void;
  onNavigate: (route: Route) => void;
};

export function ArtistScreen({ id, nowPlaying, onPlay, onNavigate }: Props) {
  const [load, retry] = useLoad(id, getArtist);
  if (load.status === "loading") return <Loading />;
  if (load.status === "error")
    return <LoadError what="this artist" error={load.error} onRetry={retry} />;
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
        <PlayButton
          label={`Play ${artist.name}`}
          disabled={songs.length === 0}
          onClick={() => onPlay(songs, 0)}
        />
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
