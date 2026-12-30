import type { Track } from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { AlbumMenu } from "../components/AlbumMenu";
import { Cover } from "../components/Cover";
import { ListPlayButton } from "../components/ListActions";
import { LoadError, Loading } from "../components/Status";
import { TrackList } from "../components/TrackList";
import type { CurrentSong } from "../player/nowPlaying";
import type { Player } from "../player/usePlayer";
import { queries } from "../queries";

type Props = {
  id: string;
  player: Player;
  nowPlaying: CurrentSong | null;
  onPlay: (tracks: readonly Track[], start: number) => void;
};

export function AlbumScreen({ id, player, nowPlaying, onPlay }: Props) {
  const load = useQuery(queries.album(id));
  if (load.isError && !load.data)
    return <LoadError what="this album" error={load.error} onRetry={() => load.refetch()} />;
  if (!load.data) return <Loading />;
  const album = load.data;
  const count = album.tracks.length;
  return (
    <>
      <header className="detail-head">
        <Cover src={album.artworkUrl} seed={album.id} size={200} radius={8} />
        <div className="detail-text">
          <span className="detail-kind">{album.subtitle}</span>
          <h1 className="detail-title">{album.title}</h1>
          <span className="muted">
            {[album.artist, `${count} ${count === 1 ? "song" : "songs"}`]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
      </header>
      <section className="detail-body">
        <div className="list-actions">
          <ListPlayButton player={player} tracks={album.tracks} name={album.title} />
          {count > 0 && <AlbumMenu id={album.id} title={album.title} />}
        </div>
        {count > 0 ? (
          <TrackList
            tracks={album.tracks}
            nowPlaying={nowPlaying}
            numbered
            onPlay={(i) => onPlay(album.tracks, i)}
          />
        ) : (
          <p className="muted">This album has no songs to play.</p>
        )}
      </section>
    </>
  );
}
