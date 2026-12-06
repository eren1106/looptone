import type { Mix } from "@looptone/core";
import { PlaylistCover } from "./PlaylistCover";
import "./mixes.css";

/** A mix on Home: its cover, its name and one line on what is inside. */
export function MixCard({ mix, onOpen }: { mix: Mix; onOpen: () => void }) {
  return (
    <button type="button" className="card" onClick={onOpen}>
      <PlaylistCover covers={mix.covers} songs={mix.tracks.length} seed={mix.id} radius={8} />
      <span className="track-text">
        <span className="card-title ellipsis">{mix.title}</span>
        <span className="card-sub mix-line">{mix.line}</span>
      </span>
    </button>
  );
}
