import type { AlbumSummary } from "@looptone/core";
import { Cover } from "./Cover";

export function AlbumCard({ album, onOpen }: { album: AlbumSummary; onOpen: () => void }) {
  return (
    <button type="button" className="card" onClick={onOpen}>
      <Cover src={album.artworkUrl} seed={album.id} radius={8} />
      <span className="track-text">
        <span className="card-title ellipsis">{album.title}</span>
        <span className="card-sub ellipsis">{album.subtitle}</span>
      </span>
    </button>
  );
}
