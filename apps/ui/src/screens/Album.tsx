import type { Track, TrackId } from "@looptone/core";
import { getAlbum } from "../api";
import { Cover } from "../components/Cover";
import { PlayButton } from "../components/PlayButton";
import { LoadError, Loading } from "../components/Status";
import { TrackList } from "../components/TrackList";
import { useLoad } from "../useLoad";

type Props = {
  id: string;
  nowPlaying: TrackId | null;
  onPlay: (tracks: readonly Track[], start: number) => void;
};

export function AlbumScreen({ id, nowPlaying, onPlay }: Props) {
  const [load, retry] = useLoad(id, getAlbum);
  if (load.status === "loading") return <Loading />;
  if (load.status === "error")
    return <LoadError what="this album" error={load.error} onRetry={retry} />;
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
        <PlayButton
          label={`Play ${album.title}`}
          disabled={count === 0}
          onClick={() => onPlay(album.tracks, 0)}
        />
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
