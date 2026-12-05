import type { Track, VideoId } from "@looptone/core";
import { getCharts } from "../api";
import { AlbumCard } from "../components/AlbumCard";
import { SearchIcon } from "../components/Icons";
import { ResumeCard } from "../components/ResumeCard";
import { LoadError, Loading } from "../components/Status";
import { TrackTile } from "../components/TrackTile";
import { greeting } from "../format";
import type { Player } from "../player/usePlayer";
import type { Route } from "../route";
import { useLoad } from "../useLoad";

const POPULAR_SHOWN = 6;
const RELEASES_SHOWN = 12;

type Props = {
  player: Player;
  nowPlaying: VideoId | null;
  onPlay: (tracks: readonly Track[], start: number) => void;
  onNavigate: (route: Route) => void;
  onOpenSearch: () => void;
};

export function HomeScreen({ player, nowPlaying, onPlay, onNavigate, onOpenSearch }: Props) {
  const [charts, retry] = useLoad("charts", getCharts);

  return (
    <>
      <button
        type="button"
        className="search-link"
        aria-keyshortcuts="Control+K"
        onClick={onOpenSearch}
      >
        <SearchIcon />
        <span className="grow">What do you want to play?</span>
        <kbd className="key">Ctrl K</kbd>
      </button>

      <section className="section" aria-labelledby="greeting">
        <h1 id="greeting" className="greeting">
          {greeting(new Date().getHours())}
        </h1>
        <ResumeCard player={player} />
      </section>

      {charts.status === "loading" && <Loading />}
      {charts.status === "error" && <LoadError what="what is popular" onRetry={retry} />}
      {charts.status === "ready" && charts.data.trending.length > 0 && (
        <section className="section" aria-labelledby="popular">
          <h2 id="popular" className="section-title">
            Popular right now
          </h2>
          <div className="tile-grid">
            {charts.data.trending.slice(0, POPULAR_SHOWN).map((track, i) => (
              <TrackTile
                key={track.videoId}
                track={track}
                active={track.videoId === nowPlaying}
                variant="home"
                onPlay={() => onPlay(charts.data.trending, i)}
              />
            ))}
          </div>
        </section>
      )}
      {charts.status === "ready" && charts.data.newReleases.length > 0 && (
        <section className="section" aria-labelledby="releases">
          <h2 id="releases" className="section-title">
            New releases
          </h2>
          <div className="card-grid">
            {charts.data.newReleases.slice(0, RELEASES_SHOWN).map((album) => (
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
