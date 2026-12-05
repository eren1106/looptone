import type { PlaylistSummary } from "@looptone/core";
import { useId, useState } from "react";
import { getRecent } from "../api";
import { artistNames, formatDuration, songCount } from "../format";
import { type Suggestion, suggestions } from "../library/suggest";
import { useLibrary } from "../library/useLibrary";
import { useLoad } from "../useLoad";
import { useSearchResults } from "../useSearchResults";
import { Cover } from "./Cover";
import { CloseIcon, SearchIcon } from "./Icons";

const RESULTS = 10;
const loadRecent = () => getRecent(20);

/** "Find songs for your playlist": search all music, or pick from what the user plays. */
export function AddSongs({ playlist }: { playlist: PlaylistSummary }) {
  const { state, addToPlaylist } = useLibrary();
  const [query, setQuery] = useState("");
  const trimmed = query.trim();
  const { results, failed } = useSearchResults(trimmed);
  const [recent] = useLoad("recent-for-playlists", loadRecent);
  const inputId = useId();
  const have = new Set<string>(playlist.trackIds);

  const rows: Suggestion[] = trimmed
    ? results?.query === trimmed
      ? results.data.songs.slice(0, RESULTS).map((track) => ({ track, why: "" }))
      : []
    : suggestions(
        recent.status === "ready" ? recent.data : [],
        state.likes.map((l) => l.track),
        have,
      );

  const label = !trimmed
    ? rows.length > 0
      ? "Suggested from what you play"
      : "Search for a song, then add it."
    : failed
      ? "Search isn't working. Check that the Looptone server is running."
      : results?.query !== trimmed
        ? "Searching…"
        : songCount(rows.length);

  return (
    <section className="add-songs" aria-labelledby={`${inputId}-heading`}>
      <h2 id={`${inputId}-heading`} className="section-title">
        {playlist.trackIds.length === 0 ? "Find songs for your playlist" : "Add more songs"}
      </h2>
      <div className="add-search">
        <SearchIcon size={18} />
        <label htmlFor={inputId} className="sr-only">
          Search for songs to add
        </label>
        <input
          id={inputId}
          type="search"
          className="add-input"
          placeholder="Search for songs or artists"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || !query) return;
            e.preventDefault();
            setQuery("");
          }}
        />
        {query && (
          <button
            type="button"
            className="icon-btn add-clear"
            aria-label="Clear search"
            onClick={() => setQuery("")}
          >
            <CloseIcon />
          </button>
        )}
      </div>
      <p className="hint" role="status">
        {label}
      </p>
      {trimmed && results?.query === trimmed && rows.length === 0 ? (
        <div className="status">
          <p className="status-title">No songs match "{trimmed}"</p>
          <p className="muted">Check the spelling, or try an artist name.</p>
        </div>
      ) : (
        <ul className="add-list">
          {rows.map(({ track, why }) => {
            const added = have.has(track.videoId);
            return (
              <li key={track.videoId} className="add-row">
                <span className="song-title">
                  <Cover src={track.artworkUrl} seed={track.videoId} size={44} radius={4} />
                  <span className="track-text">
                    <span className="track-title ellipsis">{track.title}</span>
                    <span className="track-artist ellipsis">{artistNames(track)}</span>
                  </span>
                </span>
                <span className="add-why ellipsis">{why}</span>
                <span className="song-time">{formatDuration(track.durationMs)}</span>
                <button
                  type="button"
                  className="pill-btn"
                  disabled={added}
                  aria-label={
                    added
                      ? `${track.title} is in ${playlist.name}`
                      : `Add ${track.title} to ${playlist.name}`
                  }
                  onClick={() => addToPlaylist(playlist.id, [track])}
                >
                  {added ? "Added" : "Add"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
