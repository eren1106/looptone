import type { ArtistSummary, SearchResults, Track, VideoId } from "@looptone/core";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { search } from "../api";
import { Cover } from "../components/Cover";
import { CloseIcon, SearchIcon } from "../components/Icons";
import { PlayButton } from "../components/PlayButton";
import { TrackList } from "../components/TrackList";
import { artistNames } from "../format";
import type { PlayerAction } from "../player/player";
import type { Notify } from "../player/usePlayer";
import type { Route } from "../route";
import { enterAction, SONGS_SHOWN } from "./enter";

const ARTISTS_SHOWN = 6;
const DEBOUNCE_MS = 250;
const SEARCH_FAILED = "Search isn't working. Check that the Looptone server is running.";

/** A request to focus the search box. A new object each time, so the same request twice still runs. */
export type FocusRequest = { selectAll: boolean };

type Props = {
  query: string;
  onQuery: (query: string) => void;
  focus: FocusRequest;
  nowPlaying: VideoId | null;
  dispatch: (action: PlayerAction) => void;
  onNavigate: (route: Route) => void;
  notify: Notify;
};

export function SearchScreen(props: Props) {
  const { query, onQuery, focus, nowPlaying, dispatch, onNavigate, notify } = props;
  const input = useRef<HTMLInputElement>(null);
  const trimmed = query.trim();
  const { results, failed } = useSearchResults(trimmed);
  const fresh = results?.query === trimmed;
  const songs = results?.data.songs.slice(0, SONGS_SHOWN) ?? [];
  const artists = results?.data.artists.slice(0, ARTISTS_SHOWN) ?? [];

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    if (focus.selectAll) el.select();
    else el.setSelectionRange(el.value.length, el.value.length);
  }, [focus]);

  const playList = (list: readonly Track[], start: number) => {
    const track = list[start];
    if (!track) return;
    dispatch({ type: "playNow", tracks: list, start });
    notify(`Playing ${track.title}`);
  };

  /** Enter and Shift+Enter. Waits for the results when Enter comes before they arrive. */
  const act = async (shift: boolean) => {
    if (!trimmed) return;
    let data: SearchResults;
    try {
      data = await search(trimmed);
    } catch {
      notify(SEARCH_FAILED, "error");
      return;
    }
    const enter = enterAction(data, shift, nowPlaying !== null);
    if (!enter) return;
    dispatch(enter.action);
    notify(enter.message);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void act(e.shiftKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onQuery("");
    }
  };

  return (
    <>
      <div className="search-box">
        <label htmlFor="search" className="sr-only">
          Search songs and artists
        </label>
        <SearchIcon />
        <input
          ref={input}
          id="search"
          type="search"
          className="search-input"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
          placeholder="What do you want to play?"
          aria-keyshortcuts="Control+K"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {query && (
          <button
            type="button"
            className="icon-btn search-clear"
            aria-label="Clear search"
            onClick={() => {
              onQuery("");
              input.current?.focus();
            }}
          >
            <CloseIcon />
          </button>
        )}
      </div>

      {!trimmed ? (
        <p className="muted">Find a song, then press Enter to play it.</p>
      ) : failed && !fresh ? (
        <p className="status-title" role="alert">
          {SEARCH_FAILED}
        </p>
      ) : !results ? (
        <p className="muted" role="status">
          Searching…
        </p>
      ) : (
        <div className={fresh ? "results" : "results stale"}>
          {songs.length === 0 ? (
            fresh && (
              <div className="status">
                <p className="status-title">No songs match "{trimmed}"</p>
                <p className="muted">Check the spelling, or try the artist's name.</p>
              </div>
            )
          ) : (
            <div className="results-top">
              <TopResult track={songs[0] as Track} onPlay={() => playList(songs, 0)} />
              <section className="section results-songs" aria-labelledby="songs-heading">
                <h2 id="songs-heading" className="section-title">
                  Songs
                </h2>
                <TrackList
                  tracks={songs}
                  nowPlaying={nowPlaying}
                  highlightFirst
                  onPlay={(i) => playList(songs, i)}
                />
              </section>
            </div>
          )}
          {artists.length > 0 && (
            <Artists artists={artists} onOpen={(id) => onNavigate({ name: "artist", id })} />
          )}
        </div>
      )}

      <p className="key-hints">
        <span>
          <kbd className="key">Enter</kbd> Play
        </span>
        <span>
          <kbd className="key">Shift Enter</kbd> Add to queue
        </span>
        <span>
          <kbd className="key">Esc</kbd> Clear
        </span>
      </p>
    </>
  );
}

function TopResult({ track, onPlay }: { track: Track; onPlay: () => void }) {
  return (
    <section className="section results-best" aria-labelledby="top-heading">
      <h2 id="top-heading" className="section-title">
        Top result
      </h2>
      <div className="top-card">
        <Cover src={track.artworkUrl} seed={track.videoId} size={96} radius={8} />
        <div className="top-card-row">
          <span className="track-text">
            <span className="top-title">{track.title}</span>
            <span className="muted">Song · {artistNames(track)}</span>
          </span>
          <PlayButton label={`Play ${track.title}`} onClick={onPlay} />
        </div>
      </div>
      <span className="hint">
        Press <kbd className="key key-strong">Enter</kbd> to play it
      </span>
    </section>
  );
}

function Artists({
  artists,
  onOpen,
}: {
  artists: readonly ArtistSummary[];
  onOpen: (id: string) => void;
}) {
  return (
    <section className="section" aria-labelledby="artists-heading">
      <h2 id="artists-heading" className="section-title">
        Artists
      </h2>
      <div className="artist-row">
        {artists.map((artist) => (
          <button
            key={artist.id}
            type="button"
            className="artist-tile"
            onClick={() => onOpen(artist.id)}
          >
            <Cover src={artist.artworkUrl} seed={artist.id} size={132} radius="50%" />
            <span className="card-title">{artist.name}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

type Results = { query: string; data: SearchResults };

/** Debounced search. Keeps the last results on screen while the next ones load. */
function useSearchResults(query: string): { results: Results | null; failed: boolean } {
  const [results, setResults] = useState<Results | null>(null);
  const [failedQuery, setFailedQuery] = useState<string | null>(null);
  useEffect(() => {
    if (!query) return;
    let live = true;
    const timer = setTimeout(() => {
      search(query).then(
        (data) => {
          if (!live) return;
          setResults({ query, data });
          setFailedQuery(null);
        },
        () => {
          if (live) setFailedQuery(query);
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);
  return { results, failed: failedQuery === query };
}
