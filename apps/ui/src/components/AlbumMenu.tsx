import type { Track } from "@looptone/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useLibrary } from "../library/useLibrary";
import { AddToQueueItem } from "../player/addToQueue";
import { queries } from "../queries";
import { useNavigation } from "../route";
import { Check } from "./AddToPlaylist";
import { MoreIcon, PlusIcon } from "./Icons";
import { Menu } from "./Menu";
import { PlaylistCover } from "./PlaylistCover";

type Props = { id: string; title: string };

/** Asks for an album's songs, once: the answer is kept. */
export function useAlbumSongs(id: string): () => Promise<readonly Track[]> {
  const client = useQueryClient();
  return async () => (await client.fetchQuery(queries.album(id))).tracks;
}

/** An album's "⋯": every song of it to the queue, or to a playlist. */
export function AlbumMenu({ id, title }: Props) {
  return (
    <Menu
      label={`More options for ${title}`}
      className="icon-btn"
      icon={<MoreIcon />}
      menuLabel={`${title} options`}
      width={280}
    >
      {(close) => <Items id={id} title={title} close={close} />}
    </Menu>
  );
}

function Items({ id, title, close }: Props & { close: (refocus?: boolean) => void }) {
  const library = useLibrary();
  const navigation = useNavigation();
  const songs = useAlbumSongs(id);
  const tracks = useQuery(queries.album(id)).data?.tracks;
  const [failed, setFailed] = useState(false);
  const withSongs = (run: (tracks: readonly Track[]) => void) => () => {
    setFailed(false);
    songs().then(run, () => setFailed(true));
  };
  return (
    <>
      <AddToQueueItem songs={songs} name={title} close={close} />
      <hr className="menu-divider" />
      <span className="menu-title" role="status">
        {failed ? "Couldn't load this album. Try again." : "Add to playlist"}
      </span>
      <button
        type="button"
        role="menuitem"
        className="menu-item menu-pick"
        onClick={withSongs(async (tracks) => {
          close(false);
          const playlist = await library.createPlaylist(tracks);
          if (playlist) navigation.open({ name: "playlist", id: playlist.id, fresh: true });
        })}
      >
        <span className="menu-thumb">
          <PlusIcon size={18} />
        </span>
        New playlist
      </button>
      {library.state.playlists.map((p) => (
        <button
          key={p.id}
          type="button"
          role="menuitem"
          className="menu-item menu-pick"
          onClick={withSongs((tracks) => library.addToPlaylist(p.id, tracks))}
        >
          <PlaylistCover
            covers={p.covers}
            songs={p.trackIds.length}
            seed={p.id}
            size={32}
            radius={4}
          />
          <span className="menu-name ellipsis">{p.name}</span>
          {tracks?.every((t) => p.trackIds.includes(t.id)) && <Check on />}
        </button>
      ))}
    </>
  );
}
