import { type ArtistSummary, LANGUAGES, type Language, type TastePicks } from "@looptone/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { putTaste } from "../api";
import { Cover } from "../components/Cover";
import { CheckIcon, CloseIcon, Logo, SearchIcon } from "../components/Icons";
import { searchFailure } from "../components/Status";
import { CHECK_SERVER } from "../platform";
import type { Notify } from "../player/usePlayer";
import { queries } from "../queries";
import { useSearchResults } from "../useSearchResults";
import "./taste.css";

const LANGUAGE_NAMES: Record<Language, string> = {
  mandarin: "Mandarin",
  cantonese: "Cantonese",
  english: "English",
  malay: "Malay",
  hokkien: "Hokkien",
  korean: "Korean",
  japanese: "Japanese",
  hindi: "Hindi",
  tamil: "Tamil",
  other: "Other",
};

export const languageNames = (languages: readonly Language[]): string =>
  languages.map((l) => LANGUAGE_NAMES[l]).join(", ");

const SKIPPED: TastePicks = { languages: [], artists: [] };

type PickerProps = {
  initial: TastePicks;
  /** "Start listening" on first launch, "Save" later. */
  saveLabel: string;
  /** "Skip" on first launch: saves no picks. "Cancel" later: leaves them as they were. */
  leaveLabel: string;
  onLeave: () => void;
  onSaved: () => void;
  notify: Notify;
};

/**
 * Languages first; the artist section appears once one is picked. The artists to pick from are
 * the top artists of those languages, or any artist found by search.
 */
function TastePicker({ initial, saveLabel, leaveLabel, onLeave, onSaved, notify }: PickerProps) {
  const client = useQueryClient();
  const [languages, setLanguages] = useState<Language[]>(initial.languages);
  const [artists, setArtists] = useState<ArtistSummary[]>(initial.artists);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const searchId = useId();
  const trimmed = query.trim();
  const showArtists = languages.length > 0;
  const suggested = useQuery({
    ...queries.suggestedArtists(languages),
    enabled: showArtists,
  });
  const search = useSearchResults(showArtists ? trimmed : "");
  const shown = trimmed ? (search.data?.artists ?? []) : (suggested.data ?? []);
  const picked = new Set(artists.map((a) => a.id));

  const toggleLanguage = (l: Language) =>
    setLanguages((ls) => (ls.includes(l) ? ls.filter((x) => x !== l) : [...ls, l]));
  const toggleArtist = (a: ArtistSummary) =>
    setArtists((as) =>
      as.some((x) => x.id === a.id) ? as.filter((x) => x.id !== a.id) : [...as, a],
    );

  const save = async (picks: TastePicks) => {
    setSaving(true);
    try {
      await putTaste(picks);
    } catch {
      setSaving(false);
      notify(`Couldn't save your picks. ${CHECK_SERVER}`, "error");
      return;
    }
    client.setQueryData(queries.taste().queryKey, picks);
    // Home's charts and artists follow the picks.
    void client.invalidateQueries({ queryKey: queries.charts().queryKey });
    void client.invalidateQueries({ queryKey: queries.favouriteArtists().queryKey });
    onSaved();
  };

  return (
    <div className="taste">
      <header className="taste-head">
        <h1 className="taste-title">Make it yours</h1>
        <p className="muted">
          Pick what you listen to. Home shows popular songs in these languages, and suggestions
          start from your artists. You can change this later.
        </p>
      </header>

      <fieldset className="taste-group">
        <legend className="taste-legend">Languages you listen to</legend>
        <div className="taste-chips">
          {LANGUAGES.map((l) => (
            <button
              key={l}
              type="button"
              className="taste-chip"
              aria-pressed={languages.includes(l)}
              onClick={() => toggleLanguage(l)}
            >
              {LANGUAGE_NAMES[l]}
            </button>
          ))}
        </div>
      </fieldset>

      {showArtists && (
        <section className="taste-group" aria-labelledby="taste-artists">
          <h2 id="taste-artists" className="taste-legend">
            Artists you like
          </h2>
          <div className="taste-search">
            <label htmlFor={searchId} className="sr-only">
              Search any artist
            </label>
            <SearchIcon />
            <input
              id={searchId}
              type="search"
              className="taste-input"
              enterKeyHint="search"
              autoComplete="off"
              spellCheck={false}
              placeholder="Search any artist"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {artists.length > 0 && (
            <ul className="taste-picked" aria-label="Picked artists">
              {artists.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    className="taste-pick"
                    aria-label={`Remove ${a.name}`}
                    onClick={() => toggleArtist(a)}
                  >
                    <Cover src={a.artworkUrl} seed={a.id} size={22} radius="50%" />
                    <span className="ellipsis">{a.name}</span>
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {trimmed && search.error ? (
            <p className="muted">{searchFailure(search.error)}</p>
          ) : trimmed && search.fresh && search.data?.artistsFailed ? (
            <div>
              <p className="muted" role="status">
                Couldn't load artists.
              </p>
              <button
                type="button"
                className="ghost-btn"
                disabled={search.retrying}
                onClick={search.retry}
              >
                {search.retrying ? "Trying again…" : "Try again"}
              </button>
            </div>
          ) : trimmed && search.fresh && shown.length === 0 ? (
            <p className="muted">No artists match "{trimmed}".</p>
          ) : !trimmed && suggested.isError ? (
            <p className="muted">Couldn't load popular artists. Search for one instead.</p>
          ) : shown.length === 0 ? (
            <p className="muted" role="status">
              Finding artists…
            </p>
          ) : (
            <div className="taste-grid">
              {shown.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="taste-artist"
                  aria-pressed={picked.has(a.id)}
                  onClick={() => toggleArtist(a)}
                >
                  <span className="taste-photo">
                    <Cover src={a.artworkUrl} seed={a.id} size={96} radius="50%" />
                    {picked.has(a.id) && (
                      <span className="taste-check">
                        <CheckIcon size={16} />
                      </span>
                    )}
                  </span>
                  <span className="taste-name">{a.name}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      <footer className="taste-foot">
        <button type="button" className="chip-btn" onClick={onLeave} disabled={saving}>
          {leaveLabel}
        </button>
        <button
          type="button"
          className="pink-btn"
          disabled={saving}
          onClick={() => void save({ languages, artists })}
        >
          {saving ? "Saving…" : saveLabel}
        </button>
      </footer>
    </div>
  );
}

/** First launch, once: before anything else. Skip saves empty picks, so it is not asked again. */
export function FirstTaste({ notify }: { notify: Notify }) {
  const client = useQueryClient();
  const skip = async () => {
    try {
      await putTaste(SKIPPED);
    } catch {
      // The server is down: the app shows its usual message. Ask again next time.
    }
    client.setQueryData(queries.taste().queryKey, SKIPPED);
  };
  return (
    <div className="welcome">
      <Logo />
      <main className="welcome-main">
        <div className="welcome-inner">
          <TastePicker
            initial={SKIPPED}
            saveLabel="Start listening"
            leaveLabel="Skip"
            onLeave={() => void skip()}
            onSaved={() => {}}
            notify={notify}
          />
        </div>
      </main>
    </div>
  );
}

/** "Your taste" from Home: the same picker, with the current picks. */
export function TasteScreen({ notify, onDone }: { notify: Notify; onDone: () => void }) {
  const taste = useQuery(queries.taste());
  if (taste.isPending) return null;
  return (
    <TastePicker
      initial={taste.data ?? SKIPPED}
      saveLabel="Save"
      leaveLabel="Cancel"
      onLeave={onDone}
      onSaved={() => {
        notify("Saved. Home now follows your picks.");
        onDone();
      }}
      notify={notify}
    />
  );
}
