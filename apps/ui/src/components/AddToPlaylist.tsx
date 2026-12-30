import { type Track, videoIdOf } from "@looptone/core";
import type { ReactNode } from "react";
import { useLibrary } from "../library/useLibrary";
import { AddToQueueItem } from "../player/addToQueue";
import { RadioItem } from "../player/radio";
import { useNavigation } from "../route";
import { AddCircleIcon, CheckedIcon, MoreIcon, PlusIcon } from "./Icons";
import { Menu } from "./Menu";
import { LikedCover, PlaylistCover } from "./PlaylistCover";

/** A round check: pink and ticked when on, an empty ring when off. */
export const Check = ({ on }: { on: boolean }) =>
  on ? <CheckedIcon /> : <span className="check-off" aria-hidden="true" />;

/**
 * The + beside a song: "Add to queue", then the user's playlists to tick and untick, and "New
 * playlist".
 * It turns into a pink check once the song is in a playlist. Liked songs is in the menu too, but
 * the heart beside this button already shows it, so it does not count toward the check.
 *
 * With `more`, it is a row's "⋯" instead, where a phone has no room for a button per action: the
 * same playlists, then `more`'s items.
 */
export function AddToPlaylist({
  track,
  more,
}: {
  track: Track;
  more?: (close: (refocus?: boolean) => void) => ReactNode;
}) {
  const library = useLibrary();
  const navigation = useNavigation();
  const { playlists } = library.state;
  const inside = library.playlistsWith(track.id);
  const liked = library.isLiked(track.id);

  return (
    <Menu
      label={
        more
          ? `More for ${track.title}`
          : inside.length > 0
            ? `${track.title} is in ${inside.map((p) => p.name).join(", ")}. Change playlists`
            : `Add ${track.title} to a playlist`
      }
      className={
        more ? "icon-btn row-more" : `icon-btn add-btn${inside.length > 0 ? " in-playlist" : ""}`
      }
      icon={more ? <MoreIcon /> : inside.length > 0 ? <CheckedIcon /> : <AddCircleIcon />}
      menuLabel={more ? track.title : `Add ${track.title} to a playlist`}
      width={280}
      align="end"
    >
      {(close) => (
        <>
          <AddToQueueItem songs={[track]} name={track.title} close={close} />
          <hr className="menu-divider" />
          <span className="menu-title">Add to playlist</span>
          <button
            type="button"
            role="menuitem"
            className="menu-item menu-pick"
            onClick={async () => {
              close(false);
              const playlist = await library.createPlaylist([track]);
              if (playlist) navigation.open({ name: "playlist", id: playlist.id, fresh: true });
            }}
          >
            <span className="menu-thumb">
              <PlusIcon size={18} />
            </span>
            New playlist
          </button>
          <hr className="menu-divider" />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={liked}
            className="menu-item menu-pick"
            onClick={() => library.toggleLike(track)}
          >
            <LikedCover size={32} radius={4} />
            <span className="menu-name ellipsis">Liked songs</span>
            <Check on={liked} />
          </button>
          {playlists.map((p) => {
            const has = p.trackIds.includes(track.id);
            return (
              <button
                key={p.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={has}
                className="menu-item menu-pick"
                onClick={() =>
                  has
                    ? library.removeFromPlaylist(p.id, track)
                    : library.addToPlaylist(p.id, [track])
                }
              >
                <PlaylistCover
                  covers={p.covers}
                  songs={p.trackIds.length}
                  seed={p.id}
                  size={32}
                  radius={4}
                />
                <span className="menu-name ellipsis">{p.name}</span>
                <Check on={has} />
              </button>
            );
          })}
          {videoIdOf(track.id) && (
            <>
              <hr className="menu-divider" />
              <RadioItem source={{ from: "song", track }} close={close} />
            </>
          )}
          {more && (
            <>
              <hr className="menu-divider" />
              {more(close)}
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="menu-item menu-done"
            onClick={() => close()}
          >
            Done
          </button>
        </>
      )}
    </Menu>
  );
}
