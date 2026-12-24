import { useState } from "react";
import { ListDownloadButton } from "../components/DownloadButton";
import { FindBox } from "../components/FindBox";
import { ListMenu, ListPlayButton, ShufflePlayButton } from "../components/ListActions";
import { LikedCover } from "../components/PlaylistCover";
import { SongTable } from "../components/SongTable";
import { LoadError, Loading } from "../components/Status";
import { formatLength, songCount } from "../format";
import { LIKED_NAME } from "../library/arrange";
import { useLibrary } from "../library/useLibrary";
import type { CurrentSong } from "../player/nowPlaying";
import type { Player } from "../player/usePlayer";

type Props = { player: Player; nowPlaying: CurrentSong | null };

/** Every liked song, in the user's order. The heart on a row removes it, with Undo. */
export function LikedScreen({ player, nowPlaying }: Props) {
  const { state, reload, moveLiked } = useLibrary();
  const [query, setQuery] = useState("");
  const tracks = state.likes.map((l) => l.track);
  const count = tracks.length;
  const length = formatLength(tracks.reduce((sum, t) => sum + t.durationMs, 0));

  return (
    <>
      <header className="detail-head">
        <LikedCover size={208} radius={10} />
        <div className="detail-text">
          <span className="detail-kind">Playlist</span>
          <h1 className="detail-title playlist-title">{LIKED_NAME}</h1>
          <span className="muted">{[songCount(count), length].filter(Boolean).join(" · ")}</span>
        </div>
      </header>

      <div className="list-actions">
        <ListPlayButton player={player} tracks={tracks} name={LIKED_NAME} loop />
        <ShufflePlayButton player={player} tracks={tracks} name={LIKED_NAME} />
        <ListDownloadButton tracks={tracks} name={LIKED_NAME} />
        {count > 0 && <ListMenu list="liked" name={LIKED_NAME} />}
        <span className="grow" />
        {count > 0 && (
          <FindBox
            id="find-in-liked"
            label="Find in liked songs"
            value={query}
            onChange={setQuery}
          />
        )}
      </div>

      {state.status === "loading" && <Loading />}
      {state.status === "error" && <LoadError what="your liked songs" onRetry={reload} />}
      {state.status === "ready" &&
        (count > 0 ? (
          <SongTable
            label={LIKED_NAME}
            rows={state.likes}
            nowPlaying={nowPlaying}
            onPlay={(start) => player.play(tracks, start, true)}
            onMove={(from, to) => moveLiked(tracks, from, to)}
            query={query}
            noMatch={`No liked songs match "${query.trim()}"`}
          />
        ) : (
          <div className="status">
            <p className="status-title">Songs you like show up here</p>
            <p className="muted">Press the heart on any song to add it to Liked songs.</p>
          </div>
        ))}
    </>
  );
}
