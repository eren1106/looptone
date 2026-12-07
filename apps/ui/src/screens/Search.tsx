import {
  type ArtistSummary,
  parseYoutubeLink,
  problemText,
  type SearchResults,
  type Track,
  type YoutubeLink,
} from "@looptone/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useRef } from "react";
import { linkProblem } from "../api";
import { Cover } from "../components/Cover";
import { CloseIcon, SearchIcon } from "../components/Icons";
import { LinkNote } from "../components/LinkNote";
import { PlayButton } from "../components/PlayButton";
import { searchFailure } from "../components/Status";
import { TrackList } from "../components/TrackList";
import { artistNames } from "../format";
import { type CurrentSong, isPlaying } from "../player/nowPlaying";
import type { PlayerAction } from "../player/player";
import type { Notify } from "../player/usePlayer";
import { queries } from "../queries";
import type { Route } from "../route";
import { useSearchResults } from "../useSearchResults";
import { enterAction, SONGS_SHOWN } from "./enter";
import { ImportCard } from "./ImportCard";

const ARTISTS_SHOWN = 6;

/** A request to focus the search box. A new object each time, so the same request twice still runs. */
export type FocusRequest = { selectAll: boolean };

type Props = {
  query: string;
  onQuery: (query: string) => void;
  focus: FocusRequest;
  nowPlaying: CurrentSong | null;
  dispatch: (action: PlayerAction) => void;
  /** Play a list from a song, or pause or resume it when it is the song loaded. */
  onPlay: (tracks: readonly Track[], start: number) => void;
  onNavigate: (route: Route) => void;
  notify: Notify;
};

export function SearchScreen(props: Props) {
  const { query, onQuery, focus, nowPlaying, dispatch, onPlay, onNavigate, notify } = props;
  const input = useRef<HTMLInputElement>(null);
  const trimmed = query.trim();
  const link = parseYoutubeLink(trimmed);
  const { data: results, fresh, error } = useSearchResults(link ? "" : trimmed);
  const songs = results?.songs.slice(0, SONGS_SHOWN) ?? [];
  const artists = results?.artists.slice(0, ARTISTS_SHOWN) ?? [];
  const client = useQueryClient();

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
    // The song loaded already pauses or resumes, which needs no word.
    if (track.id !== nowPlaying?.id) notify(`Playing ${track.title}`);
    onPlay(list, start);
  };

  /** Enter and Shift+Enter. Waits for the results when Enter comes before they arrive. */
  const act = async (shift: boolean) => {
    if (!trimmed || link?.kind === "refused" || link?.kind === "playlist") return;
    let data: SearchResults;
    try {
      data =
        link?.kind === "song"
          ? { songs: [await client.fetchQuery(queries.song(link.videoId))], artists: [] }
          : await client.fetchQuery(queries.search(trimmed));
    } catch (e) {
      notify(link ? problemText(linkProblem(e)) : searchFailure(e), "error");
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
          placeholder="What do you want to play? Or paste a YouTube link"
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
        <p className="muted">
          Find a song<span className="enter-hint">, then press Enter to play it</span>.
        </p>
      ) : link?.kind === "playlist" ? (
        <ImportCard
          listId={link.listId}
          notify={notify}
          onCancel={() => {
            onQuery("");
            input.current?.focus();
          }}
        />
      ) : link?.kind === "refused" ? (
        <LinkNote problem={link.reason} />
      ) : link?.kind === "song" ? (
        <SongFromLink
          link={link}
          nowPlaying={nowPlaying}
          onPlay={(track) => playList([track], 0)}
        />
      ) : error && !fresh ? (
        <p className="status-title" role="alert">
          {searchFailure(error)}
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
              <TopResult
                track={songs[0] as Track}
                playing={isPlaying(nowPlaying, (songs[0] as Track).id)}
                onPlay={() => playList(songs, 0)}
              />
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
        <span>
          <kbd className="key">Ctrl V</kbd> Paste a YouTube playlist link to import it
        </span>
      </p>
    </>
  );
}

/** A pasted song link: that one song, with Play, Like and Add to playlist. */
function SongFromLink({
  link,
  nowPlaying,
  onPlay,
}: {
  link: Extract<YoutubeLink, { kind: "song" }>;
  nowPlaying: CurrentSong | null;
  onPlay: (track: Track) => void;
}) {
  const song = useQuery(queries.song(link.videoId));
  return (
    <div className="results">
      {link.refused && <LinkNote problem={link.refused} />}
      {song.isError && !song.data ? (
        <LinkNote problem={linkProblem(song.error)} onRetry={() => song.refetch()} />
      ) : !song.data ? (
        <p className="muted" role="status">
          Finding the song…
        </p>
      ) : (
        <div className="results-top">
          <TopResult
            heading="Song from your link"
            track={song.data}
            playing={isPlaying(nowPlaying, song.data.id)}
            onPlay={() => onPlay(song.data)}
          />
          <section className="section results-songs" aria-labelledby="songs-heading">
            <h2 id="songs-heading" className="section-title">
              Songs
            </h2>
            <TrackList
              tracks={[song.data]}
              nowPlaying={nowPlaying}
              highlightFirst
              onPlay={() => onPlay(song.data)}
            />
          </section>
        </div>
      )}
    </div>
  );
}

function TopResult({
  heading = "Top result",
  track,
  playing,
  onPlay,
}: {
  heading?: string;
  track: Track;
  playing: boolean;
  onPlay: () => void;
}) {
  return (
    <section className="section results-best" aria-labelledby="top-heading">
      <h2 id="top-heading" className="section-title">
        {heading}
      </h2>
      <div className="top-card">
        <Cover src={track.artworkUrl} seed={track.id} size={96} radius={8} />
        <div className="top-card-row">
          <span className="track-text">
            <span className="top-title">{track.title}</span>
            <span className="muted">Song · {artistNames(track)}</span>
          </span>
          <PlayButton
            label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
            playing={playing}
            onClick={onPlay}
          />
        </div>
      </div>
      <span className="hint enter-hint">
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
