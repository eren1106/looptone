import type { Track } from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { AlbumCard } from "../components/AlbumCard";
import { SearchIcon } from "../components/Icons";
import { MixCard } from "../components/MixCard";
import { ResumeCard } from "../components/ResumeCard";
import { LoadError, Loading } from "../components/Status";
import { TrackTile } from "../components/TrackTile";
import { greeting } from "../format";
import type { CurrentSong } from "../player/nowPlaying";
import type { Player } from "../player/usePlayer";
import { queries } from "../queries";
import type { Route } from "../route";
import { languageNames } from "./Taste";

const POPULAR_SHOWN = 6;
const RECENT_SHOWN = 6;
const RELEASES_SHOWN = 12;

type Props = {
  player: Player;
  nowPlaying: CurrentSong | null;
  onPlay: (tracks: readonly Track[], start: number) => void;
  onNavigate: (route: Route) => void;
  onOpenSearch: () => void;
};

export function HomeScreen({ player, nowPlaying, onPlay, onNavigate, onOpenSearch }: Props) {
  const charts = useQuery(queries.charts());
  const taste = useQuery(queries.taste());
  // Loaded each time Home opens, so it includes what played since. If the server is down, the
  // charts below already say so.
  const recent = useQuery(queries.recent(RECENT_SHOWN));
  // Built on the server once a day, so this is quick after the first visit. If it fails, Home
  // still has the rest: the charts below say when YouTube is out of reach.
  const mixes = useQuery(queries.mixes());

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

      {recent.data && recent.data.length > 0 && (
        <section className="section" aria-labelledby="jump-back">
          <h2 id="jump-back" className="section-title">
            Jump back in
          </h2>
          <div className="tile-grid">
            {recent.data.map((track, i) => (
              <TrackTile
                key={track.id}
                track={track}
                nowPlaying={nowPlaying}
                variant="home"
                onPlay={() => onPlay(recent.data, i)}
              />
            ))}
          </div>
        </section>
      )}

      {mixes.isPending && <Loading />}
      {mixes.data && (mixes.data.mixes.length > 0 || mixes.data.playsToGo > 0) && (
        <section className="section" aria-labelledby="made-for-you">
          <h2 id="made-for-you" className="section-title">
            Made for you
          </h2>
          {mixes.data.playsToGo > 0 && (
            <p className="mixes-note">
              Play {mixes.data.playsToGo} more {mixes.data.playsToGo === 1 ? "song" : "songs"} and
              Looptone starts making daily and weekly mixes for you.
            </p>
          )}
          {mixes.data.mixes.length > 0 && (
            <div className="card-grid">
              {mixes.data.mixes.map((mix) => (
                <MixCard key={mix.id} mix={mix} onOpen={() => onNavigate({ name: "mix", mix })} />
              ))}
            </div>
          )}
        </section>
      )}

      {recent.data && recent.data.length > 0 && (
        <section className="section" aria-label="Your year">
          <button
            type="button"
            className="year-link"
            onClick={() => onNavigate({ name: "year", year: new Date().getFullYear() })}
          >
            <span className="track-text grow">
              <span className="card-title">Your {new Date().getFullYear()} in music</span>
              <span className="card-sub">
                Your top songs and artists, and how much you listened
              </span>
            </span>
          </button>
        </section>
      )}

      {charts.isPending && <Loading />}
      {charts.isError && !charts.data && (
        <LoadError what="what is popular" error={charts.error} onRetry={() => charts.refetch()} />
      )}
      {charts.data && charts.data.trending.length > 0 && (
        <section className="section" aria-labelledby="popular">
          <div className="section-row">
            <h2 id="popular" className="section-title">
              Popular right now
            </h2>
            <span className="section-note">
              {taste.data?.languages.length ? `${languageNames(taste.data.languages)} · ` : ""}
              <button
                type="button"
                className="link-btn"
                onClick={() => onNavigate({ name: "taste" })}
              >
                {taste.data?.languages.length ? "Change" : "Pick your languages"}
              </button>
            </span>
          </div>
          <div className="tile-grid">
            {charts.data.trending.slice(0, POPULAR_SHOWN).map((track, i) => (
              <TrackTile
                key={track.id}
                track={track}
                nowPlaying={nowPlaying}
                variant="home"
                onPlay={() => onPlay(charts.data.trending, i)}
              />
            ))}
          </div>
        </section>
      )}
      {charts.data && charts.data.newReleases.length > 0 && (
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
