// Every listen, in memory from the first time it is asked for. The Stats page and Home look at the
// whole history on each visit; reading it from disk every time took a third of a second after a few
// years of listening. The plays table stays the truth: a changed play is read back from it.
import { SKIP_MS, type TrackId } from "@looptone/core";
import type { Database } from "./sqlite";

export type Listen = {
  readonly id: string;
  readonly trackId: TrackId;
  readonly playedAt: number;
  readonly msListened: number;
  readonly ended: boolean;
};

/** One song's counted plays. */
export type SongPlays = { plays: number; first: number; last: number };

/** A listen counts as a play once it lasts 30 s or reaches the end. */
export const isCounted = (l: Listen): boolean => l.ended || l.msListened >= SKIP_MS;

type Row = {
  id: string;
  track_id: TrackId;
  played_at: number;
  ms_listened: number;
  ended: number;
};

const toListen = (r: Row): Listen => ({
  id: r.id,
  trackId: r.track_id,
  playedAt: r.played_at,
  msListened: r.ms_listened,
  ended: r.ended === 1,
});

export function createPlayLog(db: Database) {
  const columns = "id, track_id, played_at, ms_listened, ended";
  const q = {
    all: db.prepare<Row, []>(`SELECT ${columns} FROM plays ORDER BY played_at, rowid`),
    one: db.prepare<Row, { id: string }>(`SELECT ${columns} FROM plays WHERE id = $id`),
  };
  /** Oldest first. Null until something asks. */
  let listens: Listen[] | null = null;
  const songs = new Map<TrackId, SongPlays>();

  function count(l: Listen): void {
    const s = songs.get(l.trackId);
    if (!s) songs.set(l.trackId, { plays: 1, first: l.playedAt, last: l.playedAt });
    else {
      s.plays++;
      s.first = Math.min(s.first, l.playedAt);
      s.last = Math.max(s.last, l.playedAt);
    }
  }

  function load(): Listen[] {
    if (listens) return listens;
    listens = q.all.all().map(toListen);
    for (const l of listens) if (isCounted(l)) count(l);
    return listens;
  }

  /** The index of the first listen that started at `time` or later. */
  function indexAt(list: readonly Listen[], time: number): number {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((list[mid] as Listen).playedAt < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  return {
    /** Every listen, oldest first. */
    all: (): readonly Listen[] => load(),

    /** The listens that started at `from` or later and before `to`, oldest first. */
    between(from: number, to: number): readonly Listen[] {
      const list = load();
      return list.slice(indexAt(list, from), indexAt(list, to));
    },

    /** Each song with a counted play. */
    songs(): ReadonlyMap<TrackId, SongPlays> {
      load();
      return songs;
    },

    /** The play `id` was saved. A report only adds to a play, so a counted one stays counted. */
    saved(id: string): void {
      const row = listens && q.one.get({ id });
      if (!listens || !row) return;
      const now = toListen(row);
      let at = indexAt(listens, now.playedAt);
      while (listens[at]?.playedAt === now.playedAt && listens[at]?.id !== id) at++;
      const before = listens[at]?.id === id ? listens[at] : undefined;
      listens.splice(at, before ? 1 : 0, now);
      if (isCounted(now) && !(before && isCounted(before))) count(now);
    },

    close(): void {
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}
