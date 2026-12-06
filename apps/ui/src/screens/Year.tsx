import type { TrackId, YearReview } from "@looptone/core";
import { getYear } from "../api";
import { Cover } from "../components/Cover";
import { LoadError, Loading } from "../components/Status";
import { TrackList } from "../components/TrackList";
import type { Player } from "../player/usePlayer";
import type { Route } from "../route";
import { useLoad } from "../useLoad";
import "./year.css";

type Props = {
  year: number;
  player: Player;
  nowPlaying: TrackId | null;
  onNavigate: (route: Route) => void;
  /** Show another year in place of this one. */
  onYear: (year: number) => void;
};

const loadYear = (key: string) => getYear(Number(key));
const plays = (n: number) => (n === 1 ? "1 play" : `${n.toLocaleString()} plays`);

/** A year of listening: how much, the top songs and the top artists. */
export function YearScreen({ year, player, nowPlaying, onNavigate, onYear }: Props) {
  const [load, retry] = useLoad(String(year), loadYear);
  return (
    <>
      <header className="year-head">
        <span className="detail-kind">Year in review</span>
        <h1 className="detail-title">Your {year} in music</h1>
        {load.status === "ready" && load.data.years.length > 1 && (
          <fieldset className="year-pick" aria-label="Year">
            {load.data.years.map((y) => (
              <button
                key={y}
                type="button"
                className="chip-btn"
                aria-pressed={y === year}
                onClick={() => onYear(y)}
              >
                {y}
              </button>
            ))}
          </fieldset>
        )}
      </header>
      {load.status === "loading" && <Loading />}
      {load.status === "error" && <LoadError what="your year" error={load.error} onRetry={retry} />}
      {load.status === "ready" && (
        <Review
          review={load.data}
          player={player}
          nowPlaying={nowPlaying}
          onNavigate={onNavigate}
        />
      )}
    </>
  );
}

type ReviewProps = Omit<Props, "year" | "onYear"> & { review: YearReview };

function Review({ review, player, nowPlaying, onNavigate }: ReviewProps) {
  if (review.plays === 0)
    return (
      <div className="status">
        <p className="status-title">Nothing played in {review.year}</p>
        <p className="muted">Songs you listen to for 30 seconds or more show up here.</p>
      </div>
    );
  const tracks = review.topSongs.map((s) => s.track);
  const stats: [string, number][] = [
    ["minutes listened", review.minutes],
    ["plays", review.plays],
    ["different songs", review.songs],
    ["artists", review.artists],
  ];
  return (
    <>
      <dl className="year-stats">
        {stats.map(([label, value]) => (
          <div key={label} className="year-stat">
            <dt>{label}</dt>
            <dd>{value.toLocaleString()}</dd>
          </div>
        ))}
      </dl>

      <section className="section" aria-labelledby="top-songs">
        <h2 id="top-songs" className="section-title">
          Top songs
        </h2>
        <TrackList
          tracks={tracks}
          why={review.topSongs.map((s) => plays(s.plays))}
          nowPlaying={nowPlaying}
          numbered
          onPlay={(i) => player.dispatch({ type: "playNow", tracks, start: i })}
        />
      </section>

      <section className="section" aria-labelledby="top-artists">
        <h2 id="top-artists" className="section-title">
          Top artists
        </h2>
        <ol className="card-grid year-artists">
          {review.topArtists.map((artist, i) => (
            <li key={artist.name}>
              <button
                type="button"
                className="card"
                disabled={!artist.id}
                onClick={() => onNavigate({ name: "artist", id: artist.id })}
              >
                <Cover src={artist.artworkUrl} seed={artist.name} radius="50%" />
                <span className="track-text">
                  <span className="card-title ellipsis">
                    {i + 1}. {artist.name}
                  </span>
                  <span className="card-sub">{plays(artist.plays)}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
