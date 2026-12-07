import type { Track } from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { LockIcon, Logo, SearchIcon } from "../components/Icons";
import { LoadError } from "../components/Status";
import { TrackTile } from "../components/TrackTile";
import { queries } from "../queries";

const TILES = 6;
const PLACEHOLDERS = ["p1", "p2", "p3", "p4", "p5", "p6"];

type Props = {
  /** The first character typed. Search takes over from here. */
  onType: (text: string) => void;
  onPlay: (tracks: readonly Track[], start: number) => void;
};

/** First launch: shown until the first song plays. */
export function Welcome({ onType, onPlay }: Props) {
  const charts = useQuery(queries.charts());
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  return (
    <div className="welcome">
      <Logo />
      <main className="welcome-main">
        <div className="welcome-inner">
          <div className="welcome-hero">
            <h1 className="welcome-title">What do you want to hear?</h1>
            <div className="welcome-search">
              <label htmlFor="welcome-search" className="sr-only">
                Search for a song or an artist
              </label>
              <SearchIcon size={22} />
              <input
                ref={input}
                id="welcome-search"
                type="search"
                className="welcome-input"
                autoComplete="off"
                spellCheck={false}
                placeholder="A song, an artist, a mood"
                onChange={(e) => e.target.value && onType(e.target.value)}
              />
            </div>
            <p className="welcome-line">
              Play your first song. Looptone learns what you like as you listen. No account and no
              sign-in.
            </p>
          </div>

          {(!charts.data || charts.data.trending.length > 0) && (
            <section className="section welcome-popular" aria-labelledby="popular">
              <h2 id="popular" className="welcome-subtitle">
                Or start with what is popular right now
              </h2>
              {charts.isError && !charts.data ? (
                <LoadError
                  what="popular songs"
                  error={charts.error}
                  onRetry={() => charts.refetch()}
                />
              ) : (
                <div className="tile-grid tile-grid-welcome">
                  {!charts.data
                    ? PLACEHOLDERS.map((key) => (
                        <span key={key} className="tile tile-welcome tile-placeholder" />
                      ))
                    : charts.data.trending
                        .slice(0, TILES)
                        .map((track, i) => (
                          <TrackTile
                            key={track.id}
                            track={track}
                            nowPlaying={null}
                            variant="welcome"
                            onPlay={() => onPlay(charts.data.trending, i)}
                          />
                        ))}
                </div>
              )}
            </section>
          )}
        </div>
      </main>
      <p className="welcome-foot">
        <LockIcon />
        Your library and listening history stay on this device.
      </p>
    </div>
  );
}
