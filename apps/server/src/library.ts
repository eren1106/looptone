// The library on disk: liked songs, playlists and plays. Inputs are already parsed; this file trusts
// its types. Every write that touches more than one row runs in one transaction.
import type { Database } from "bun:sqlite";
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
  type Track,
  type TrackKind,
  type VideoId,
} from "@looptone/core";
import { transaction } from "./db";

/** The result of a playlist edit. "conflict" means the playlist is not in the state the edit assumed. */
export type Edit =
  | { ok: true; playlist: Playlist }
  | { ok: false; error: "not-found" | "conflict" };

export type Library = ReturnType<typeof createLibrary>;

type TrackRow = {
  video_id: VideoId;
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

/** A playlist slot: which song, and when it went in. */
type Entry = { videoId: VideoId; addedAt: number };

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
      `INSERT INTO tracks (video_id, title, album_id, duration_ms, artwork_url, kind)
       VALUES ($videoId, $title, $albumId, $durationMs, $artworkUrl, $kind)
       ON CONFLICT (video_id) DO UPDATE SET
         title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE title END,
         album_id = coalesce(excluded.album_id, album_id),
         duration_ms = CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE duration_ms END,
         artwork_url = CASE WHEN excluded.artwork_url <> '' THEN excluded.artwork_url ELSE artwork_url END,
         kind = excluded.kind`,
    ),
    clearTrackArtists: db.prepare("DELETE FROM track_artists WHERE video_id = $videoId"),
    insertTrackArtist: db.prepare(
      `INSERT INTO track_artists (video_id, position, artist_id, name)
       VALUES ($videoId, $position, $artistId, $name)`,
    ),
    tracks: db.prepare<TrackRow, { ids: string }>(
      `SELECT t.video_id, t.title, t.album_id, a.name AS album_name, t.duration_ms, t.artwork_url, t.kind
       FROM tracks t LEFT JOIN albums a ON a.id = t.album_id
       WHERE t.video_id IN (SELECT value FROM json_each($ids))`,
    ),
    trackArtists: db.prepare<
      { video_id: VideoId; artist_id: string | null; name: string },
      { ids: string }
    >(
      `SELECT video_id, artist_id, name FROM track_artists
       WHERE video_id IN (SELECT value FROM json_each($ids)) ORDER BY video_id, position`,
    ),

    likes: db.prepare<{ video_id: VideoId; at: number }, []>(
      "SELECT video_id, at FROM feedback WHERE kind = 'like' ORDER BY at DESC, video_id",
    ),
    like: db.prepare(
      `INSERT INTO feedback (video_id, kind, at) VALUES ($videoId, 'like', $at)
       ON CONFLICT (video_id, kind) DO NOTHING`,
    ),
    likedAt: db.prepare<{ at: number }, { videoId: string }>(
      "SELECT at FROM feedback WHERE video_id = $videoId AND kind = 'like'",
    ),
    unlike: db.prepare("DELETE FROM feedback WHERE video_id = $videoId AND kind = 'like'"),
    imported: db.prepare(
      `INSERT INTO feedback (video_id, kind, at) VALUES ($videoId, 'import', $at)
       ON CONFLICT (video_id, kind) DO NOTHING`,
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
    entries: db.prepare<{ video_id: VideoId; added_at: number }, { id: string }>(
      "SELECT video_id, added_at FROM playlist_tracks WHERE playlist_id = $id ORDER BY position",
    ),
    allEntries: db.prepare<
      { playlist_id: PlaylistId; video_id: VideoId; duration_ms: number; artwork_url: string },
      []
    >(
      `SELECT pt.playlist_id, pt.video_id, t.duration_ms, t.artwork_url
       FROM playlist_tracks pt JOIN tracks t ON t.video_id = pt.video_id
       ORDER BY pt.playlist_id, pt.position`,
    ),
    clearEntries: db.prepare("DELETE FROM playlist_tracks WHERE playlist_id = $id"),
    insertEntry: db.prepare(
      `INSERT INTO playlist_tracks (playlist_id, position, video_id, added_at)
       VALUES ($id, $position, $videoId, $addedAt)`,
    ),

    // A report can arrive twice or late: the listened time and "ended" only grow.
    upsertPlay: db.prepare(
      `INSERT INTO plays (id, video_id, played_at, ms_listened, position_ms, ended)
       VALUES ($id, $videoId, $playedAt, $msListened, $positionMs, $ended)
       ON CONFLICT (id) DO UPDATE SET
         ms_listened = max(ms_listened, excluded.ms_listened),
         position_ms = excluded.position_ms,
         ended = max(ended, excluded.ended)`,
    ),
    history: db.prepare<
      { id: string; video_id: VideoId; played_at: number; ms_listened: number; ended: number },
      { before: number; limit: number }
    >(
      `SELECT id, video_id, played_at, ms_listened, ended FROM plays
       WHERE played_at < $before ORDER BY played_at DESC, id DESC LIMIT $limit`,
    ),
    recent: db.prepare<{ video_id: VideoId }, { limit: number }>(
      `SELECT video_id FROM plays GROUP BY video_id
       ORDER BY max(played_at) DESC LIMIT $limit`,
    ),
    lastPlay: db.prepare<{ video_id: VideoId; played_at: number; position_ms: number }, []>(
      "SELECT video_id, played_at, position_ms FROM plays ORDER BY played_at DESC, id DESC LIMIT 1",
    ),
  };

  function saveTrack(track: Track): void {
    if (track.album) q.upsertAlbum.run({ id: track.album.id, name: track.album.name });
    q.upsertTrack.run({
      videoId: track.videoId,
      title: track.title,
      albumId: track.album?.id ?? null,
      durationMs: track.durationMs,
      artworkUrl: track.artworkUrl,
      kind: track.kind,
    });
    if (track.artists.length === 0) return;
    q.clearTrackArtists.run({ videoId: track.videoId });
    track.artists.forEach((artist, position) => {
      if (artist.id) q.upsertArtist.run({ id: artist.id, name: artist.name });
      q.insertTrackArtist.run({
        videoId: track.videoId,
        position,
        artistId: artist.id || null,
        name: artist.name,
      });
    });
  }

  function tracksById(ids: readonly VideoId[]): Map<VideoId, Track> {
    const json = JSON.stringify([...new Set(ids)]);
    const artists = new Map<VideoId, Track["artists"]>();
    for (const row of q.trackArtists.all({ ids: json })) {
      const list = artists.get(row.video_id) ?? [];
      list.push({ id: row.artist_id ?? "", name: row.name });
      artists.set(row.video_id, list);
    }
    const out = new Map<VideoId, Track>();
    for (const row of q.tracks.all({ ids: json })) {
      out.set(row.video_id, {
        videoId: row.video_id,
        title: row.title,
        artists: artists.get(row.video_id) ?? [],
        ...(row.album_id ? { album: { id: row.album_id, name: row.album_name ?? "" } } : {}),
        durationMs: row.duration_ms,
        artworkUrl: row.artwork_url,
        kind: row.kind,
      });
    }
    return out;
  }

  /** Tracks for `ids` in the same order. Every stored id has its track: writes save the track first. */
  const orderedTracks = (ids: readonly VideoId[]): Track[] => {
    const found = tracksById(ids);
    return ids.flatMap((id) => found.get(id) ?? []);
  };

  function summarize(
    row: PlaylistRow,
    songs: readonly { videoId: VideoId; durationMs: number; artworkUrl: string }[],
  ): PlaylistSummary {
    const covers: string[] = [];
    for (const song of songs) {
      if (covers.length === COVERS) break;
      if (song.artworkUrl && !covers.includes(song.artworkUrl)) covers.push(song.artworkUrl);
    }
    return {
      id: row.id,
      name: row.name,
      trackIds: songs.map((s) => s.videoId),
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
    q.entries.all({ id }).map((r) => ({ videoId: r.video_id, addedAt: r.added_at }));

  function writeEntries(id: PlaylistId, entries: readonly Entry[]): void {
    q.clearEntries.run({ id });
    for (const [position, e] of entries.entries())
      q.insertEntry.run({ id, position, videoId: e.videoId, addedAt: e.addedAt });
    q.touchPlaylist.run({ id, at: now() });
  }

  function getPlaylist(id: PlaylistId): Playlist | null {
    const row = q.playlist.get({ id });
    if (!row) return null;
    const entries = readEntries(id);
    const found = tracksById(entries.map((e) => e.videoId));
    const tracks = entries.flatMap((e) => {
      const track = found.get(e.videoId);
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
      const next = change(readEntries(id));
      if (!next) return { ok: false, error: "conflict" };
      writeEntries(id, next);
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
      const entries = tracks.map((t) => ({ videoId: t.videoId, addedAt: at }));
      writeEntries(
        id,
        insertNew([], entries, (e) => e.videoId),
      );
      return getPlaylist(id) as Playlist;
    });
  }

  return {
    likes(): SavedTrack[] {
      const rows = q.likes.all();
      const found = tracksById(rows.map((r) => r.video_id));
      return rows.flatMap((r) => {
        const track = found.get(r.video_id);
        return track ? [{ track, addedAt: r.at }] : [];
      });
    },

    /** Like a song. Liking it again keeps the first date. */
    like(track: Track, likedAt: number = now()): SavedTrack {
      return transaction(db, () => {
        saveTrack(track);
        q.like.run({ videoId: track.videoId, at: likedAt });
        const at = q.likedAt.get({ videoId: track.videoId })?.at ?? likedAt;
        return { track: orderedTracks([track.videoId])[0] as Track, addedAt: at };
      });
    },

    unlike(videoId: VideoId): void {
      q.unlike.run({ videoId });
    },

    playlists(): PlaylistSummary[] {
      const songs = new Map<
        PlaylistId,
        { videoId: VideoId; durationMs: number; artworkUrl: string }[]
      >();
      for (const r of q.allEntries.all()) {
        const list = songs.get(r.playlist_id) ?? [];
        list.push({ videoId: r.video_id, durationMs: r.duration_ms, artworkUrl: r.artwork_url });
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
        for (const track of input.tracks) q.imported.run({ videoId: track.videoId, at });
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
      const added = tracks.map((t) => ({ videoId: t.videoId, addedAt: at }));
      return editEntries(
        id,
        (entries) => insertNew(entries, added, (e) => e.videoId, position),
        () => {
          for (const track of tracks) saveTrack(track);
        },
      );
    },

    /** Remove the song at `position`, if it is still `videoId`. */
    removeTrack(id: PlaylistId, position: number, videoId: VideoId): Edit {
      return editEntries(id, (entries) =>
        entries[position]?.videoId === videoId ? removeAt(entries, position) : null,
      );
    },

    /** Move the song at `from` to `to`, if it is still `videoId`. */
    moveTrack(id: PlaylistId, from: number, to: number, videoId: VideoId): Edit {
      return editEntries(id, (entries) =>
        entries[from]?.videoId === videoId && inRange(entries, to)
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
          videoId: report.track.videoId,
          playedAt: report.playedAt,
          msListened: report.msListened,
          positionMs: report.positionMs,
          ended: report.ended ? 1 : 0,
        });
      });
    },

    /** Plays newest first, `limit` at a time, started before `before`. */
    history(limit: number, before: number = Number.MAX_SAFE_INTEGER): HistoryPage {
      const rows = q.history.all({ before, limit: limit + 1 });
      const page = rows.slice(0, limit);
      const found = tracksById(page.map((r) => r.video_id));
      return {
        entries: page.flatMap((r) => {
          const track = found.get(r.video_id);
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
        next: rows.length > limit ? (page.at(-1)?.played_at ?? null) : null,
      };
    },

    /** Different songs, the most recently played first. */
    recent(limit: number): Track[] {
      return orderedTracks(q.recent.all({ limit }).map((r) => r.video_id));
    },

    lastPlay(): LastPlay | null {
      const row = q.lastPlay.get();
      const track = row && orderedTracks([row.video_id])[0];
      return row && track ? { track, playedAt: row.played_at, positionMs: row.position_ms } : null;
    },

    /** Release the prepared statements. The library is unusable afterwards. */
    close(): void {
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}
