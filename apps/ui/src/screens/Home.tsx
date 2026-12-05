import type { Track, TrackId } from "@looptone/core";
import { getCharts, getRecent } from "../api";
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
const RECENT_SHOWN = 6;
const loadRecent = () => getRecent(RECENT_SHOWN);
const RELEASES_SHOWN = 12;

type Props = {
  player: Player;
  nowPlaying: TrackId | null;
  onPlay: (tracks: readonly Track[], start: number) => void;
  onNavigate: (route: Route) => void;
  onOpenSearch: () => void;
};

export function HomeScreen({ player, nowPlaying, onPlay, onNavigate, onOpenSearch }: Props) {
  const [charts, retry] = useLoad("charts", getCharts);
  // Loaded each time Home opens, so it includes what played since. If the server is down, the
  // charts below already say so.
  const [recent] = useLoad("recent", loadRecent);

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

      {recent.status === "ready" && recent.data.length > 0 && (
        <section className="section" aria-labelledby="jump-back">
          <h2 id="jump-back" className="section-title">
            Jump back in
          </h2>
          <div className="tile-grid">
            {recent.data.map((track, i) => (
              <TrackTile
                key={track.id}
                track={track}
                active={track.id === nowPlaying}
                variant="home"
                onPlay={() => onPlay(recent.data, i)}
              />
            ))}
          </div>
        </section>
      )}

      {charts.status === "loading" && <Loading />}
      {charts.status === "error" && (
        <LoadError what="what is popular" error={charts.error} onRetry={retry} />
      )}
      {charts.status === "ready" && charts.data.trending.length > 0 && (
        <section className="section" aria-labelledby="popular">
          <h2 id="popular" className="section-title">
            Popular right now
          </h2>
          <div className="tile-grid">
            {charts.data.trending.slice(0, POPULAR_SHOWN).map((track, i) => (
              <TrackTile
                key={track.id}
                track={track}
                active={track.id === nowPlaying}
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
