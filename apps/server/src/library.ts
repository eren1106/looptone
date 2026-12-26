// The library on disk: liked songs, playlists and plays. Inputs are already parsed; this file trusts
// its types. Every write that touches more than one row runs in one transaction.

import {
  type HistoryPage,
  inRange,
  insertNew,
  type LastPlay,
  moveItem,
  type Playlist,
  type PlaylistId,
  type PlaylistSummary,
  type PlayReport,
  removeAt,
  type SavedTrack,
  type SongList,
  type Track,
  type TrackId,
  type TrackKind,
} from "@looptone/core";
import { transaction } from "./db";
import { createPlayLog } from "./plays";
import { createSongOrder } from "./songOrder";
import type { Database } from "./sqlite";

/** The result of a playlist edit. "conflict" means the playlist is not in the state the edit assumed. */
export type Edit =
  | { ok: true; playlist: Playlist }
  | { ok: false; error: "not-found" | "conflict" };

export type Library = ReturnType<typeof createLibrary>;

type TrackRow = {
  track_id: TrackId;
  title: string;
  album_id: string | null;
  album_name: string | null;
  duration_ms: number;
  artwork_url: string;
  kind: TrackKind;
};

type PlaylistRow = {
  id: PlaylistId;
  name: string;
  imported_from: string | null;
  imported_at: number | null;
  created_at: number;
  updated_at: number;
};

/** The artist a song is filed under: the first one it credits. `artworkUrl` is the song's cover. */
export type Lead = { id: string; name: string; artworkUrl: string };

/** A playlist slot: which song, and when it went in. */
type Entry = { trackId: TrackId; addedAt: number };

const COVERS = 4;
const DEFAULT_NAME = "My playlist #";

/**
 * The statements are prepared once and live as long as the library: more than db.query() caches.
 * Call close() before closing the database, or the file stays open.
 */
export function createLibrary(db: Database, now: () => number = Date.now) {
  const q = {
    upsertAlbum: db.prepare(
      `INSERT INTO albums (id, name) VALUES ($id, $name)
       ON CONFLICT (id) DO UPDATE SET name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE name END`,
    ),
    upsertArtist: db.prepare(
      `INSERT INTO artists (id, name) VALUES ($id, $name)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name`,
    ),
    // A later copy of a song can know less (artist pages give no length): keep what is known.
    upsertTrack: db.prepare(
      `INSERT INTO tracks (track_id, title, album_id, duration_ms, artwork_url, kind)
       VALUES ($trackId, $title, $albumId, $durationMs, $artworkUrl, $kind)
       ON CONFLICT (track_id) DO UPDATE SET
         title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE title END,
         album_id = coalesce(excluded.album_id, album_id),
         duration_ms = CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE duration_ms END,
         artwork_url = CASE WHEN excluded.artwork_url <> '' THEN excluded.artwork_url ELSE artwork_url END,
         kind = excluded.kind`,
    ),
    clearTrackArtists: db.prepare("DELETE FROM track_artists WHERE track_id = $trackId"),
    insertTrackArtist: db.prepare(
      `INSERT INTO track_artists (track_id, position, artist_id, name)
       VALUES ($trackId, $position, $artistId, $name)`,
    ),
    tracks: db.prepare<TrackRow, { ids: string }>(
      `SELECT t.track_id, t.title, t.album_id, a.name AS album_name, t.duration_ms, t.artwork_url, t.kind
       FROM tracks t LEFT JOIN albums a ON a.id = t.album_id
       WHERE t.track_id IN (SELECT value FROM json_each($ids))`,
    ),
    trackArtists: db.prepare<
      { track_id: TrackId; artist_id: string | null; name: string },
      { ids: string }
    >(
      `SELECT track_id, artist_id, name FROM track_artists
       WHERE track_id IN (SELECT value FROM json_each($ids)) ORDER BY track_id, position`,
    ),
    leads: db.prepare<
      { track_id: TrackId; artist_id: string | null; name: string; artwork_url: string },
      { ids: string }
    >(
      `SELECT ta.track_id, ta.artist_id, ta.name, t.artwork_url
       FROM track_artists ta JOIN tracks t ON t.track_id = ta.track_id
       WHERE ta.position = 0 AND ta.track_id IN (SELECT value FROM json_each($ids))`,
    ),

    like: db.prepare(
      `INSERT INTO feedback (track_id, kind, at) VALUES ($trackId, 'like', $at)
       ON CONFLICT (track_id, kind) DO NOTHING`,
    ),
    likedAt: db.prepare<{ at: number }, { trackId: string }>(
      "SELECT at FROM feedback WHERE track_id = $trackId AND kind = 'like'",
    ),
    unlike: db.prepare("DELETE FROM feedback WHERE track_id = $trackId AND kind = 'like'"),
    dislike: db.prepare(
      `INSERT INTO feedback (track_id, kind, at) VALUES ($trackId, 'dislike', $at)
       ON CONFLICT (track_id, kind) DO NOTHING`,
    ),
    undislike: db.prepare("DELETE FROM feedback WHERE track_id = $trackId AND kind = 'dislike'"),
    imported: db.prepare(
      `INSERT INTO feedback (track_id, kind, at) VALUES ($trackId, 'import', $at)
       ON CONFLICT (track_id, kind) DO NOTHING`,
    ),

    playlists: db.prepare<PlaylistRow, []>(
      "SELECT * FROM playlists ORDER BY created_at DESC, rowid DESC",
    ),
    playlist: db.prepare<PlaylistRow, { id: string }>("SELECT * FROM playlists WHERE id = $id"),
    playlistNames: db.prepare<{ name: string }, []>("SELECT name FROM playlists"),
    insertPlaylist: db.prepare(
      `INSERT INTO playlists (id, name, imported_from, imported_at, created_at, updated_at)
       VALUES ($id, $name, $importedFrom, $importedAt, $at, $at)`,
    ),
    renamePlaylist: db.prepare(
      "UPDATE playlists SET name = $name, updated_at = $at WHERE id = $id",
    ),
    touchPlaylist: db.prepare("UPDATE playlists SET updated_at = $at WHERE id = $id"),
    deletePlaylist: db.prepare("DELETE FROM playlists WHERE id = $id"),
    entries: db.prepare<{ track_id: TrackId; added_at: number }, { id: string }>(
      "SELECT track_id, added_at FROM playlist_tracks WHERE playlist_id = $id ORDER BY position",
    ),
    allEntries: db.prepare<
      { playlist_id: PlaylistId; track_id: TrackId; duration_ms: number; artwork_url: string },
      []
    >(
      `SELECT pt.playlist_id, pt.track_id, t.duration_ms, t.artwork_url
       FROM playlist_tracks pt JOIN tracks t ON t.track_id = pt.track_id
       ORDER BY pt.playlist_id, pt.position`,
    ),
    clearEntries: db.prepare(
      `DELETE FROM playlist_tracks
       WHERE playlist_id = $id AND position >= $from AND position < $to`,
    ),
    insertEntry: db.prepare(
      `INSERT INTO playlist_tracks (playlist_id, position, track_id, added_at)
       VALUES ($id, $position, $trackId, $addedAt)`,
    ),

    // A report can arrive twice or late: the listened time and "ended" only grow.
    upsertPlay: db.prepare(
      `INSERT INTO plays (id, track_id, played_at, ms_listened, position_ms, ended)
       VALUES ($id, $trackId, $playedAt, $msListened, $positionMs, $ended)
       ON CONFLICT (id) DO UPDATE SET
         ms_listened = max(ms_listened, excluded.ms_listened),
         position_ms = excluded.position_ms,
         ended = max(ended, excluded.ended)`,
    ),
    history: db.prepare<
      { id: string; track_id: TrackId; played_at: number; ms_listened: number; ended: number },
      { before: number; limit: number }
    >(
      `SELECT id, track_id, played_at, ms_listened, ended FROM plays
       WHERE played_at < $before AND played_at >= coalesce(
         (SELECT played_at FROM plays WHERE played_at < $before
          ORDER BY played_at DESC LIMIT 1 OFFSET $limit - 1), 0)
       ORDER BY played_at DESC, id DESC`,
    ),
    olderPlay: db.prepare<{ found: number }, { before: number }>(
      "SELECT 1 AS found FROM plays WHERE played_at < $before LIMIT 1",
    ),
    recent: db.prepare<{ track_id: TrackId }, { limit: number }>(
      `SELECT track_id FROM plays GROUP BY track_id
       ORDER BY max(played_at) DESC LIMIT $limit`,
    ),
    lastPlay: db.prepare<{ track_id: TrackId; played_at: number; position_ms: number }, []>(
      "SELECT track_id, played_at, position_ms FROM plays ORDER BY played_at DESC, id DESC LIMIT 1",
    ),
  };

  const plays = createPlayLog(db);
  const order = createSongOrder(db);
  /** Each song's lead artist, once asked for. Null for a song that credits none. */
  const leads = new Map<TrackId, Lead | null>();

  function saveTrack(track: Track): void {
    leads.delete(track.id);
    if (track.album) q.upsertAlbum.run({ id: track.album.id, name: track.album.name });
    q.upsertTrack.run({
      trackId: track.id,
      title: track.title,
      albumId: track.album?.id ?? null,
      durationMs: track.durationMs,
      artworkUrl: track.artworkUrl,
      kind: track.kind,
    });
    if (track.artists.length === 0) return;
    q.clearTrackArtists.run({ trackId: track.id });
    track.artists.forEach((artist, position) => {
      if (artist.id) q.upsertArtist.run({ id: artist.id, name: artist.name });
      q.insertTrackArtist.run({
        trackId: track.id,
        position,
        artistId: artist.id || null,
        name: artist.name,
      });
    });
  }

  function tracksById(ids: readonly TrackId[]): Map<TrackId, Track> {
    const json = JSON.stringify([...new Set(ids)]);
    const artists = new Map<TrackId, Track["artists"]>();
    for (const row of q.trackArtists.all({ ids: json })) {
      const list = artists.get(row.track_id) ?? [];
      list.push({ id: row.artist_id ?? "", name: row.name });
      artists.set(row.track_id, list);
    }
    const out = new Map<TrackId, Track>();
    for (const row of q.tracks.all({ ids: json })) {
      out.set(row.track_id, {
        id: row.track_id,
        title: row.title,
        artists: artists.get(row.track_id) ?? [],
        ...(row.album_id ? { album: { id: row.album_id, name: row.album_name ?? "" } } : {}),
        durationMs: row.duration_ms,
        artworkUrl: row.artwork_url,
        kind: row.kind,
      });
    }
    return out;
  }

  /** Tracks for `ids` in the same order. Every stored id has its track: writes save the track first. */
  const orderedTracks = (ids: readonly TrackId[]): Track[] => {
    const found = tracksById(ids);
    return ids.flatMap((id) => found.get(id) ?? []);
  };

  function listSongs(list: SongList): SavedTrack[] {
    const songs = order.songs(list);
    const found = tracksById(songs.map((s) => s.trackId));
    return songs.flatMap((s) => {
      const track = found.get(s.trackId);
      return track ? [{ track, addedAt: s.at }] : [];
    });
  }

  /** The lead artist of each song that credits one. */
  function leadsOf(ids: Iterable<TrackId>): ReadonlyMap<TrackId, Lead | null> {
    const missing = [...ids].filter((id) => !leads.has(id));
    if (missing.length === 0) return leads;
    for (const id of missing) leads.set(id, null);
    for (const r of q.leads.all({ ids: JSON.stringify(missing) }))
      leads.set(r.track_id, {
        id: r.artist_id ?? "",
        name: r.name,
        artworkUrl: r.artwork_url,
      });
    return leads;
  }

  function summarize(
    row: PlaylistRow,
    songs: readonly { id: TrackId; durationMs: number; artworkUrl: string }[],
  ): PlaylistSummary {
    const covers: string[] = [];
    for (const song of songs) {
      if (covers.length === COVERS) break;
      if (song.artworkUrl && !covers.includes(song.artworkUrl)) covers.push(song.artworkUrl);
    }
    return {
      id: row.id,
      name: row.name,
      trackIds: songs.map((s) => s.id),
      durationMs: songs.reduce((sum, s) => sum + s.durationMs, 0),
      covers,
      ...(row.imported_from && row.imported_at !== null
        ? { importedFrom: { youtubePlaylistId: row.imported_from, importedAt: row.imported_at } }
        : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  const readEntries = (id: PlaylistId): Entry[] =>
    q.entries.all({ id }).map((r) => ({ trackId: r.track_id, addedAt: r.added_at }));

  /** Store `after` where `before` is stored, writing only the positions that differ. */
  function writeEntries(id: PlaylistId, before: readonly Entry[], after: readonly Entry[]): void {
    const same = (i: number) =>
      before[i]?.trackId === after[i]?.trackId && before[i]?.addedAt === after[i]?.addedAt;
    let from = 0;
    let to = Math.max(before.length, after.length);
    while (from < to && same(from)) from++;
    while (to > from && same(to - 1)) to--;
    q.clearEntries.run({ id, from, to });
    for (const [i, e] of after.slice(from, to).entries())
      q.insertEntry.run({ id, position: from + i, trackId: e.trackId, addedAt: e.addedAt });
    q.touchPlaylist.run({ id, at: now() });
  }

  function getPlaylist(id: PlaylistId): Playlist | null {
    const row = q.playlist.get({ id });
    if (!row) return null;
    const entries = readEntries(id);
    const found = tracksById(entries.map((e) => e.trackId));
    const tracks = entries.flatMap((e) => {
      const track = found.get(e.trackId);
      return track ? [{ track, addedAt: e.addedAt }] : [];
    });
    return {
      ...summarize(
        row,
        tracks.map((t) => t.track),
      ),
      tracks,
    };
  }

  /** Change a playlist's songs in one transaction. `change` returns null when the edit no longer fits. */
  const editEntries = (
    id: PlaylistId,
    change: (entries: Entry[]) => Entry[] | null,
    before?: () => void,
  ): Edit =>
    transaction(db, (): Edit => {
      if (!q.playlist.get({ id })) return { ok: false, error: "not-found" };
      before?.();
      const entries = readEntries(id);
      const next = change(entries);
      if (!next) return { ok: false, error: "conflict" };
      writeEntries(id, entries, next);
      return { ok: true, playlist: getPlaylist(id) as Playlist };
    });

  function defaultName(): string {
    const names = q.playlistNames.all().map((r) => r.name);
    let n = names.length + 1;
    while (names.includes(`${DEFAULT_NAME}${n}`)) n++;
    return `${DEFAULT_NAME}${n}`;
  }

  function createPlaylist(input: {
    name?: string;
    tracks?: readonly Track[];
    importedFrom?: { youtubePlaylistId: string; importedAt: number };
  }): Playlist {
    const id = crypto.randomUUID() as PlaylistId;
    return transaction(db, () => {
      const at = now();
      q.insertPlaylist.run({
        id,
        name: input.name?.trim() || defaultName(),
        importedFrom: input.importedFrom?.youtubePlaylistId ?? null,
        importedAt: input.importedFrom?.importedAt ?? null,
        at,
      });
      const tracks = input.tracks ?? [];
      for (const track of tracks) saveTrack(track);
      const entries = tracks.map((t) => ({ trackId: t.id, addedAt: at }));
      writeEntries(
        id,
        [],
        insertNew([], entries, (e) => e.trackId),
      );
      return getPlaylist(id) as Playlist;
    });
  }

  return {
    /** Store songs so that other tables can name them: downloads and local files. */
    saveTracks(tracks: readonly Track[]): void {
      transaction(db, () => {
        for (const track of tracks) saveTrack(track);
      });
    },

    /** The stored songs for `ids`, in the same order. Unknown ids are left out. */
    tracks: orderedTracks,

    leads: leadsOf,

    /** Every listen, for the Stats page and for suggestions. */
    plays,

    /** The order of Liked songs, Downloaded and Local files. */
    order,

    /** The songs of one of those lists, from top to bottom. */
    listSongs,

    likes: (): SavedTrack[] => listSongs("liked"),

    /**
     * Like a song. Liking it again keeps the first date and its place. `likedAt` is an undo: the
     * song gets back the date and the place it had.
     */
    like(track: Track, likedAt?: number): SavedTrack {
      return transaction(db, () => {
        saveTrack(track);
        const at = likedAt ?? now();
        const isNew = q.like.run({ trackId: track.id, at }).changes > 0;
        if (isNew && likedAt === undefined) order.forget("liked", track.id);
        return {
          track: orderedTracks([track.id])[0] as Track,
          addedAt: q.likedAt.get({ trackId: track.id })?.at ?? at,
        };
      });
    },

    unlike(trackId: TrackId): void {
      q.unlike.run({ trackId });
    },

    /** "Not for me": the song is no longer suggested. */
    dislike(track: Track): void {
      transaction(db, () => {
        saveTrack(track);
        q.dislike.run({ trackId: track.id, at: now() });
      });
    },

    undislike(trackId: TrackId): void {
      q.undislike.run({ trackId });
    },

    playlists(): PlaylistSummary[] {
      const songs = new Map<
        PlaylistId,
        { id: TrackId; durationMs: number; artworkUrl: string }[]
      >();
      for (const r of q.allEntries.all()) {
        const list = songs.get(r.playlist_id) ?? [];
        list.push({ id: r.track_id, durationMs: r.duration_ms, artworkUrl: r.artwork_url });
        songs.set(r.playlist_id, list);
      }
      return q.playlists.all().map((row) => summarize(row, songs.get(row.id) ?? []));
    },

    playlist: getPlaylist,

    createPlaylist,

    /**
     * Save a YouTube playlist as a new playlist. Each song also counts as a weak like for
     * recommendations; it does not appear in Liked songs.
     */
    importPlaylist(input: {
      name: string;
      tracks: readonly Track[];
      youtubePlaylistId: string;
    }): Playlist {
      return transaction(db, () => {
        const at = now();
        const playlist = createPlaylist({
          name: input.name,
          tracks: input.tracks,
          importedFrom: { youtubePlaylistId: input.youtubePlaylistId, importedAt: at },
        });
        for (const track of input.tracks) q.imported.run({ trackId: track.id, at });
        return playlist;
      });
    },

    renamePlaylist(id: PlaylistId, name: string): Edit {
      const { changes } = q.renamePlaylist.run({ id, name, at: now() });
      return changes === 0
        ? { ok: false, error: "not-found" }
        : { ok: true, playlist: getPlaylist(id) as Playlist };
    },

    deletePlaylist(id: PlaylistId): void {
      q.deletePlaylist.run({ id });
    },

    /** Add songs at `position` (default: the end). Songs already in the playlist are left out. */
    addTracks(id: PlaylistId, tracks: readonly Track[], position?: number, addedAt?: number): Edit {
      const at = addedAt ?? now();
      const added = tracks.map((t) => ({ trackId: t.id, addedAt: at }));
      return editEntries(
        id,
        (entries) => insertNew(entries, added, (e) => e.trackId, position),
        () => {
          for (const track of tracks) saveTrack(track);
        },
      );
    },

    /** Remove the song at `position`, if it is still `trackId`. */
    removeTrack(id: PlaylistId, position: number, trackId: TrackId): Edit {
      return editEntries(id, (entries) =>
        entries[position]?.trackId === trackId ? removeAt(entries, position) : null,
      );
    },

    /** Move the song at `from` to `to`, if it is still `trackId`. */
    moveTrack(id: PlaylistId, from: number, to: number, trackId: TrackId): Edit {
      return editEntries(id, (entries) =>
        entries[from]?.trackId === trackId && inRange(entries, to)
          ? moveItem(entries, from, to)
          : null,
      );
    },

    /** Create or update the play `id`. Safe to repeat: the last report wins, listened time only grows. */
    recordPlay(id: string, report: PlayReport): void {
      transaction(db, () => {
        saveTrack(report.track);
        q.upsertPlay.run({
          id,
          trackId: report.track.id,
          playedAt: report.playedAt,
          msListened: report.msListened,
          positionMs: report.positionMs,
          ended: report.ended ? 1 : 0,
        });
      });
      plays.saved(id);
    },

    /**
     * Plays newest first, `limit` at a time, started before `before`. Plays that started in the same
     * millisecond stay on one page, over the limit if need be: the next page starts by time.
     */
    history(limit: number, before: number = Number.MAX_SAFE_INTEGER): HistoryPage {
      const page = q.history.all({ before, limit });
      const last = page.at(-1)?.played_at ?? 0;
      const found = tracksById(page.map((r) => r.track_id));
      return {
        entries: page.flatMap((r) => {
          const track = found.get(r.track_id);
          return track
            ? [
                {
                  id: r.id,
                  track,
                  playedAt: r.played_at,
                  msListened: r.ms_listened,
                  ended: r.ended === 1,
                },
              ]
            : [];
        }),
        next: q.olderPlay.get({ before: last }) ? last : null,
      };
    },

    /** Different songs, the most recently played first. */
    recent(limit: number): Track[] {
      return orderedTracks(q.recent.all({ limit }).map((r) => r.track_id));
    },

    lastPlay(): LastPlay | null {
      const row = q.lastPlay.get();
      const track = row && orderedTracks([row.track_id])[0];
      return row && track ? { track, playedAt: row.played_at, positionMs: row.position_ms } : null;
    },

    /** Release the prepared statements. The library is unusable afterwards. */
    close(): void {
      plays.close();
      order.close();
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}
