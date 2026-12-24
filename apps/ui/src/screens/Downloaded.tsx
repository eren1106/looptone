import type { SavedTrack } from "@looptone/core";
import { useState } from "react";
import { FindBox } from "../components/FindBox";
import { ListMenu, ListPlayButton, ShufflePlayButton } from "../components/ListActions";
import { DownloadedCover } from "../components/PlaylistCover";
import { SongTable } from "../components/SongTable";
import { formatBytes, formatLength, songCount } from "../format";
import { LIST_NAME } from "../library/arrange";
import { useDownloads } from "../library/useDownloads";
import type { CurrentSong } from "../player/nowPlaying";
import type { Player } from "../player/usePlayer";

const NAME = LIST_NAME.downloaded;

type Props = { player: Player; nowPlaying: CurrentSong | null };

/** Songs saved on this computer, in the user's order, and the ones still on their way. */
export function DownloadedScreen({ player, nowPlaying }: Props) {
  const { list, move } = useDownloads();
  const [query, setQuery] = useState("");
  const saved: SavedTrack[] = [];
  const waiting: SavedTrack[] = [];
  let bytes = 0;
  for (const d of list) {
    if (d.status.state === "done") {
      saved.push({ track: d.track, addedAt: d.status.savedAt });
      bytes += d.status.bytes;
    } else waiting.push({ track: d.track, addedAt: d.requestedAt });
  }
  const tracks = saved.map((s) => s.track);
  const length = formatLength(tracks.reduce((sum, t) => sum + t.durationMs, 0));
  const meta = [songCount(tracks.length), length, tracks.length > 0 ? formatBytes(bytes) : ""];

  return (
    <>
      <header className="detail-head">
        <DownloadedCover size={208} radius={10} />
        <div className="detail-text">
          <span className="detail-kind">Playlist</span>
          <h1 className="detail-title playlist-title">{NAME}</h1>
          <span className="muted">{meta.filter(Boolean).join(" · ")}</span>
        </div>
      </header>

      <div className="list-actions">
        <ListPlayButton player={player} tracks={tracks} name={NAME} loop />
        <ShufflePlayButton player={player} tracks={tracks} name={NAME} />
        {tracks.length > 0 && <ListMenu list="downloaded" name={NAME} />}
        <span className="grow" />
        {tracks.length > 0 && (
          <FindBox
            id="find-in-downloaded"
            label="Find in downloaded songs"
            value={query}
            onChange={setQuery}
          />
        )}
      </div>

      {waiting.length > 0 && (
        <section className="section" aria-labelledby="waiting">
          <h2 id="waiting" className="section-title">
            Downloading
          </h2>
          <SongTable
            label="Songs downloading"
            rows={waiting}
            nowPlaying={nowPlaying}
            onPlay={(start) =>
              player.play(
                waiting.map((w) => w.track),
                start,
              )
            }
            compact
          />
        </section>
      )}

      {tracks.length > 0 ? (
        <SongTable
          label={NAME}
          rows={saved}
          nowPlaying={nowPlaying}
          onPlay={(start) => player.play(tracks, start, true)}
          onMove={(from, to) => move(tracks, from, to)}
          query={query}
          noMatch={`No downloaded songs match "${query.trim()}"`}
        />
      ) : (
        waiting.length === 0 && (
          <div className="status">
            <p className="status-title">Songs you download show up here</p>
            <p className="muted">
              Press the download button on any song or playlist. Downloaded songs play with no
              internet connection.
            </p>
          </div>
        )
      )}
    </>
  );
}
