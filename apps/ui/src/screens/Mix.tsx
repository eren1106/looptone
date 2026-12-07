import type { Mix, TrackId } from "@looptone/core";
import { useState } from "react";
import { ListPlayButton, ShufflePlayButton } from "../components/ListActions";
import { PlaylistCover } from "../components/PlaylistCover";
import { TrackList } from "../components/TrackList";
import { songCount } from "../format";
import type { CurrentSong } from "../player/nowPlaying";
import type { Player } from "../player/usePlayer";

type Props = { mix: Mix; player: Player; nowPlaying: CurrentSong | null };

/** A mix's songs, each with why it is there and a "Not for me" button. */
export function MixScreen({ mix, player, nowPlaying }: Props) {
  const [hidden, setHidden] = useState<ReadonlySet<TrackId>>(new Set());
  const shown = mix.tracks.filter((s) => !hidden.has(s.track.id));
  const tracks = shown.map((s) => s.track);
  const hide = (id: TrackId, on: boolean) =>
    setHidden((h) => {
      const next = new Set(h);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <>
      <header className="detail-head">
        <PlaylistCover
          covers={mix.covers}
          songs={tracks.length}
          seed={mix.id}
          size={208}
          radius={10}
        />
        <div className="detail-text">
          <span className="detail-kind">Made for you</span>
          <h1 className="detail-title">{mix.title}</h1>
          <span className="muted">
            {mix.line} · {songCount(tracks.length)}
          </span>
        </div>
      </header>
      <section className="detail-body" aria-label={`Songs in ${mix.title}`}>
        <div className="list-actions">
          <ListPlayButton player={player} tracks={tracks} name={mix.title} />
          <ShufflePlayButton player={player} tracks={tracks} name={mix.title} />
        </div>
        <TrackList
          tracks={tracks}
          why={shown.map((s) => s.why)}
          nowPlaying={nowPlaying}
          onPlay={(i) => player.play(tracks, i)}
          onNotForMe={(i) => {
            const track = tracks[i];
            if (!track) return;
            hide(track.id, true);
            player.dislike(track, () => hide(track.id, false));
          }}
        />
      </section>
    </>
  );
}
