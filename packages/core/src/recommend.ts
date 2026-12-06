// Recommendation scoring: the owner's own listening turned into a taste, and suggestions ranked by
// it. Pure: the server gathers the signals and the candidates, this file only does the arithmetic.
import type { Track, TrackId } from "./types";

/** One thing the owner did with a song. A play becomes "ended", "skip" or a plain "play". */
export type SignalKind = "like" | "import" | "ended" | "play" | "skip" | "dislike";

export type Signal = {
  trackId: TrackId;
  artists: Track["artists"];
  kind: SignalKind;
  at: number;
};

/** "import" is a song that came in with an imported playlist: a weak like. "dislike" is "Not for me". */
export const SIGNAL_WEIGHTS: Record<SignalKind, number> = {
  like: 3,
  import: 1,
  ended: 1,
  play: 0,
  skip: -2,
  dislike: -5,
};

/** A signal counts half as much after this long. */
export const HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000;
/** A listen that stops before this, short of the end, is a skip. */
export const SKIP_MS = 30_000;
/** This many "Not for me" songs from one artist, and the artist is no longer suggested. */
export const BLOCK_AFTER_DISLIKES = 2;
/** A song whose own score is at or below this is not suggested: a skip in the last 30 days. */
const UNWANTED_SCORE = -1;
const DAY_MS = 24 * 60 * 60 * 1000;

export function playSignal(play: { msListened: number; ended: boolean }): SignalKind {
  if (play.ended) return "ended";
  return play.msListened < SKIP_MS ? "skip" : "play";
}

/** Artists are matched by name: one artist can come with an id from one page and none from another. */
export const artistKey = (name: string): string => name.trim().toLowerCase();

export type Taste = {
  tracks: ReadonlyMap<TrackId, number>;
  artists: ReadonlyMap<string, number>;
  /** How to show an artist, and its YouTube id when one is known. */
  artistInfo: ReadonlyMap<string, { id: string; name: string }>;
  disliked: ReadonlySet<TrackId>;
  blockedArtists: ReadonlySet<string>;
  /** When each song last played. */
  lastPlayed: ReadonlyMap<TrackId, number>;
  /**
   * The key of each artist the owner picked, by YouTube id. A song credits an artist by a shorter
   * name than the artist's page ("Mock Artist" against "模擬 - Mock Artist"); the id is the same.
   */
  picked: ReadonlyMap<string, string>;
};

/** An artist's key in a taste: a picked artist's, when the id is one, else its name's. */
export const artistKeyIn = (
  taste: Pick<Taste, "picked">,
  artist: { id: string; name: string },
): string => (artist.id && taste.picked.get(artist.id)) || artistKey(artist.name);

/**
 * Sum the signals per song and per artist, each weighed down by its age. An artist the owner picked
 * on first launch counts as much as a like, and does not fade: the owner said so outright.
 */
export function buildTaste(
  signals: readonly Signal[],
  now: number,
  picked: readonly { id: string; name: string }[] = [],
): Taste {
  const tracks = new Map<TrackId, number>();
  const artists = new Map<string, number>();
  const artistInfo = new Map<string, { id: string; name: string }>();
  const disliked = new Set<TrackId>();
  const dislikesPerArtist = new Map<string, Set<TrackId>>();
  const lastPlayed = new Map<TrackId, number>();
  const pickedKeys = new Map(picked.map((a) => [a.id, artistKey(a.name)]));
  const add = <K>(map: Map<K, number>, key: K, value: number) =>
    map.set(key, (map.get(key) ?? 0) + value);

  for (const s of signals) {
    const value = SIGNAL_WEIGHTS[s.kind] * 0.5 ** (Math.max(0, now - s.at) / HALF_LIFE_MS);
    add(tracks, s.trackId, value);
    if (s.kind === "dislike") disliked.add(s.trackId);
    if (s.kind === "ended" || s.kind === "play" || s.kind === "skip")
      lastPlayed.set(s.trackId, Math.max(lastPlayed.get(s.trackId) ?? 0, s.at));
    for (const artist of s.artists) {
      const key = artistKeyIn({ picked: pickedKeys }, artist);
      if (!key) continue;
      add(artists, key, value);
      const known = artistInfo.get(key);
      if (!known || (!known.id && artist.id)) artistInfo.set(key, artist);
      if (s.kind === "dislike")
        dislikesPerArtist.set(key, (dislikesPerArtist.get(key) ?? new Set()).add(s.trackId));
    }
  }
  for (const artist of picked) {
    const key = artistKey(artist.name);
    if (!key) continue;
    add(artists, key, SIGNAL_WEIGHTS.like);
    // The page's name, which mixes are named and seeded by: songs may credit a shorter one.
    artistInfo.set(key, { id: artist.id, name: artist.name });
  }
  const blockedArtists = new Set(
    [...dislikesPerArtist].filter(([, ids]) => ids.size >= BLOCK_AFTER_DISLIKES).map(([k]) => k),
  );
  return { tracks, artists, artistInfo, disliked, blockedArtists, lastPlayed, picked: pickedKeys };
}

/** The artists the owner likes most, best first. */
export function topArtists(taste: Taste, n: number): { id: string; name: string }[] {
  return [...taste.artists]
    .filter(([key, score]) => score > 0 && !taste.blockedArtists.has(key))
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .flatMap(([key]) => taste.artistInfo.get(key) ?? []);
}

/** False for a song marked "Not for me", by a blocked artist, or skipped lately. */
export function isWanted(taste: Taste, track: Track): boolean {
  if (taste.disliked.has(track.id)) return false;
  if (track.artists.some((a) => taste.blockedArtists.has(artistKeyIn(taste, a)))) return false;
  return (taste.tracks.get(track.id) ?? 0) > UNWANTED_SCORE;
}

/** A song a source offered, and the artist whose song or page led to it. */
export type Candidate = { track: Track; seed: string };

/** A suggested song and the line that says why it is there. */
export type Suggestion = { track: Track; why: string };

export type RankOptions = {
  now: number;
  limit: number;
  /** Leave out songs played this recently. */
  recentMs?: number;
  /** Leave out every song the owner has played. */
  neverPlayed?: boolean;
  /** At most this many songs per artist. */
  perArtist?: number;
  /** About this share of the list goes to artists the owner does not play yet. */
  newShare?: number;
};

/** Positive and negative scores, compressed so that one huge artist does not drown the rest. */
const lift = (s: number) => Math.sign(s) * Math.log1p(Math.abs(s));

/**
 * Rank candidates for the owner. A song offered by several seeds collects a point from each, more
 * when the owner likes the seed; the owner's feelings about the song and its artist add or take
 * away. Then: unwanted and recent songs go, each artist gets at most `perArtist` songs, and about
 * `newShare` of the list goes to new artists, spread through it.
 */
export function rank(
  taste: Taste,
  candidates: readonly Candidate[],
  options: RankOptions,
): Suggestion[] {
  const { now, limit, recentMs = DAY_MS, neverPlayed = false } = options;
  const { perArtist = 2, newShare = 0.3 } = options;
  const scored = new Map<
    TrackId,
    { track: Track; seed: string; score: number; seedLift: number }
  >();

  for (const { track, seed } of candidates) {
    const seedLift = Math.max(0, lift(taste.artists.get(artistKey(seed)) ?? 0));
    const found = scored.get(track.id);
    if (found) {
      found.score += 1 + seedLift;
      if (seedLift > found.seedLift) Object.assign(found, { seed, seedLift });
      continue;
    }
    const own = lift(taste.tracks.get(track.id) ?? 0);
    const artist = lift(taste.artists.get(primaryKey(taste, track)) ?? 0);
    scored.set(track.id, { track, seed, seedLift, score: 1 + seedLift + own + artist });
  }

  const known: Suggestion[] = [];
  const fresh: Suggestion[] = [];
  const perArtistCount = new Map<string, number>();
  const ordered = [...scored.values()].sort((a, b) => b.score - a.score);
  for (const { track, seed } of ordered) {
    if (!isWanted(taste, track)) continue;
    const played = taste.lastPlayed.get(track.id);
    if (played !== undefined && (neverPlayed || now - played < recentMs)) continue;
    const key = primaryKey(taste, track);
    const count = perArtistCount.get(key) ?? 0;
    if (count >= perArtist) continue;
    perArtistCount.set(key, count + 1);
    const isKnown = (taste.artists.get(key) ?? 0) > 0;
    (isKnown ? known : fresh).push({ track, why: why(taste, track, seed) });
  }

  const out: Suggestion[] = [];
  let newTaken = 0;
  while (out.length < limit && (known.length > 0 || fresh.length > 0)) {
    const wantNew = newTaken < Math.round((out.length + 1) * newShare);
    const pick = (wantNew && fresh.length > 0) || known.length === 0 ? fresh : known;
    if (pick === fresh) newTaken++;
    out.push(pick.shift() as Suggestion);
  }
  return out;
}

const primaryKey = (taste: Taste, track: Track) =>
  artistKeyIn(taste, track.artists[0] ?? { id: "", name: "" });

function why(taste: Taste, track: Track, seed: string): string {
  const artist = track.artists[0]?.name ?? "";
  const key = primaryKey(taste, track);
  if ((taste.tracks.get(track.id) ?? 0) > 0) return "A song you enjoy";
  if (artist && key === artistKey(seed)) return `More from ${artist}`;
  if (track.artists[0]?.id && taste.picked.has(track.artists[0].id)) return `You picked ${artist}`;
  if ((taste.artists.get(key) ?? 0) > 0) return `You often play ${artist}`;
  return `Fans of ${seed} play this`;
}

/** Morning, afternoon, evening or night, for an hour of the day from 0 to 23. */
export type PartOfDay = "morning" | "afternoon" | "evening" | "night";

export function partOfDay(hour: number): PartOfDay {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}
