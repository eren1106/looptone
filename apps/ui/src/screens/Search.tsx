import {
  type Artist,
  type ArtistSummary,
  parseYoutubeLink,
  problemText,
  type SearchResults,
  type Track,
  type YoutubeLink,
} from "@looptone/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { linkProblem } from "../api";
import { ArtistRow } from "../components/ArtistRow";
import { Cover } from "../components/Cover";
import { CloseIcon, SearchIcon } from "../components/Icons";
import { LinkNote } from "../components/LinkNote";
import { ListPlayButton } from "../components/ListActions";
import { PlayButton } from "../components/PlayButton";
import { searchFailure } from "../components/Status";
import { TrackList } from "../components/TrackList";
import { artistNames } from "../format";
import { touchScreen } from "../platform";
import { useGuess } from "../player/guess";
import { type CurrentSong, isPlaying } from "../player/nowPlaying";
import type { Notify, Player } from "../player/usePlayer";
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
  /** Null when the screen was opened without asking for its box, as by Back. */
  focus: FocusRequest | null;
  nowPlaying: CurrentSong | null;
  player: Player;
  /** Play a list from a song, or pause or resume it when it is the song loaded. */
  onPlay: (tracks: readonly Track[], start: number) => void;
  onNavigate: (route: Route) => void;
  notify: Notify;
};

export function SearchScreen(props: Props) {
  const { query, onQuery, focus, nowPlaying, player, onPlay, onNavigate, notify } = props;
  const input = useRef<HTMLInputElement>(null);
  const trimmed = query.trim();
  const link = parseYoutubeLink(trimmed);
  const { data: results, fresh, error, retry, retrying } = useSearchResults(link ? "" : trimmed);
  const songs = results?.songs.slice(0, SONGS_SHOWN) ?? [];
  const artists = results?.artists.slice(0, ARTISTS_SHOWN) ?? [];
  const topArtist = results?.topArtist ?? null;
  // The top artist's page: its top songs are what the card's Play button and Enter play.
  const topArtistPage = useQuery({ ...queries.artist(topArtist?.id ?? ""), enabled: !!topArtist });
  const client = useQueryClient();

  useEffect(() => {
    const el = input.current;
    // On a phone the keyboard would cover the results that are there already.
    if (!el || (touchScreen && !focus && el.value)) return;
    el.focus();
    if (focus?.selectAll) el.select();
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
    let artist: Artist | null = null;
    try {
      data =
        link?.kind === "song"
          ? {
              songs: [await client.fetchQuery(queries.song(link.videoId))],
              artists: [],
              artistsFailed: false,
              topArtist: null,
            }
          : await client.fetchQuery(queries.search(trimmed));
      if (data.topArtist) artist = await client.fetchQuery(queries.artist(data.topArtist.id));
    } catch (e) {
      notify(link ? problemText(linkProblem(e)) : searchFailure(e), "error");
      return;
    }
    const enter = enterAction(data, shift, nowPlaying !== null, artist);
    if (!enter) return;
    player.dispatch(enter.action);
    notify(enter.message);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      // On a phone this key only puts the keyboard away (keyboard.ts): the results are what to tap.
      if (!touchScreen) void act(e.shiftKey);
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
          enterKeyHint="search"
          placeholder={
            touchScreen
              ? "Song, artist or YouTube link"
              : "What do you want to play? Or paste a YouTube link"
          }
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
          {songs.length === 0 && !topArtist ? (
            fresh && (
              <div className="status">
                <p className="status-title">No songs match "{trimmed}"</p>
                <p className="muted">Check the spelling, or try the artist's name.</p>
              </div>
            )
          ) : (
            <div className="results-top">
              {topArtist ? (
                <TopResult
                  cover={
                    <Cover src={topArtist.artworkUrl} seed={topArtist.id} size={96} radius="50%" />
                  }
                  title={topArtist.name}
                  subtitle="Artist"
                  hint="to play their top songs"
                  onOpen={() => onNavigate({ name: "artist", id: topArtist.id })}
                  play={
                    <ListPlayButton
                      player={player}
                      tracks={topArtistPage.data?.topSongs ?? []}
                      name={topArtist.name}
                    />
                  }
                />
              ) : (
                <SongTopResult
                  track={songs[0] as Track}
                  playing={isPlaying(nowPlaying, (songs[0] as Track).id)}
                  onPlay={() => playList(songs, 0)}
                />
              )}
              {songs.length > 0 && (
                <section className="section results-songs" aria-labelledby="songs-heading">
                  <h2 id="songs-heading" className="section-title">
                    Songs
                  </h2>
                  <TrackList
                    tracks={songs}
                    nowPlaying={nowPlaying}
                    highlightFirst={!topArtist}
                    onPlay={(i) => playList(songs, i)}
                  />
                </section>
              )}
            </div>
          )}
          {artists.length > 0 && (
            <Artists artists={artists} onOpen={(id) => onNavigate({ name: "artist", id })} />
          )}
          {results.artistsFailed && (
            <section className="section" aria-labelledby="artists-heading">
              <h2 id="artists-heading" className="section-title">
                Artists
              </h2>
              <div>
                <p className="muted" role="status">
                  Couldn't load artists.
                </p>
                <button type="button" className="ghost-btn" disabled={retrying} onClick={retry}>
                  {retrying ? "Trying again…" : "Try again"}
                </button>
              </div>
            </section>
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
          <SongTopResult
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

function SongTopResult({
  heading,
  track,
  playing,
  onPlay,
}: {
  heading?: string;
  track: Track;
  playing: boolean;
  onPlay: () => void;
}) {
  useGuess(track);
  return (
    <TopResult
      {...(heading ? { heading } : {})}
      cover={<Cover src={track.artworkUrl} seed={track.id} size={96} radius={8} />}
      title={track.title}
      subtitle={`Song · ${artistNames(track)}`}
      hint="to play it"
      play={
        <PlayButton
          label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
          playing={playing}
          onClick={onPlay}
        />
      }
    />
  );
}

/** The big card beside the songs: what Enter plays. With `onOpen` the whole card opens it. */
function TopResult({
  heading = "Top result",
  cover,
  title,
  subtitle,
  hint,
  play,
  onOpen,
}: {
  heading?: string;
  cover: ReactNode;
  title: string;
  subtitle: string;
  hint: string;
  play: ReactNode;
  onOpen?: () => void;
}) {
  const text = (
    <>
      <span className="top-title">{title}</span>
      <span className="muted">{subtitle}</span>
    </>
  );
  return (
    <section className="section results-best" aria-labelledby="top-heading">
      <h2 id="top-heading" className="section-title">
        {heading}
      </h2>
      <div className="top-card">
        {cover}
        <div className="top-card-row">
          {onOpen ? (
            <button type="button" className="track-text top-card-open" onClick={onOpen}>
              {text}
            </button>
          ) : (
            <span className="track-text">{text}</span>
          )}
          {play}
        </div>
      </div>
      <span className="hint enter-hint">
        Press <kbd className="key key-strong">Enter</kbd> {hint}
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
      <ArtistRow artists={artists} onOpen={onOpen} />
    </section>
  );
}
