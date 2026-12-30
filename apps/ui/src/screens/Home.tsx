import type { Track } from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { AlbumCard } from "../components/AlbumCard";
import { ArtistRow } from "../components/ArtistRow";
import { SearchIcon } from "../components/Icons";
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
const FOR_YOU_SHOWN = 6;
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
  // The artists played most, then those picked on "Artists you like". Read from this computer, so
  // it shows at once and needs no YouTube.
  const artists = useQuery(queries.favouriteArtists());
  // Needs YouTube. When that is out of reach, the charts below already say so.
  const forYou = useQuery(queries.forYou());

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
                onPlay={() => onPlay(recent.data, i)}
              />
            ))}
          </div>
        </section>
      )}

      {artists.data && artists.data.length > 0 && (
        <section className="section" aria-labelledby="your-artists">
          <h2 id="your-artists" className="section-title">
            Artists
          </h2>
          <ArtistRow artists={artists.data} onOpen={(id) => onNavigate({ name: "artist", id })} />
        </section>
      )}

      {forYou.data && forYou.data.length > 0 && (
        <section className="section" aria-labelledby="for-you">
          <h2 id="for-you" className="section-title">
            For you
          </h2>
          <div className="tile-grid">
            {forYou.data.slice(0, FOR_YOU_SHOWN).map(({ track, why }, i) => (
              <TrackTile
                key={track.id}
                track={track}
                why={why}
                nowPlaying={nowPlaying}
                onPlay={() =>
                  onPlay(
                    forYou.data.map((song) => song.track),
                    i,
                  )
                }
              />
            ))}
          </div>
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
