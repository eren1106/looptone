import type { SongList, Track } from "@looptone/core";
import { isQueued } from "../library/order";
import { useGuess } from "../player/guess";
import { usePaused } from "../player/nowPlaying";
import { RadioItem } from "../player/radio";
import type { Player } from "../player/usePlayer";
import { MoreIcon, ShuffleIcon } from "./Icons";
import { Menu } from "./Menu";
import { PlayButton } from "./PlayButton";

type Props = {
  player: Player;
  tracks: readonly Track[];
  name: string;
  /** The list starts over after its last song, as a playlist does. */
  loop?: boolean;
};

/**
 * A list's pink play button. While the queue holds this list it pauses and resumes; otherwise it
 * plays the list from the top.
 */
export function ListPlayButton({ player, tracks, name, loop = false }: Props) {
  const paused = usePaused(player.audio);
  const { queue, suggested } = player.state;
  const queued = isQueued(
    queue.items.filter((t) => !suggested.has(t)),
    tracks,
  );
  const playing = queued && !paused;
  useGuess(queued ? null : tracks[0]);
  return (
    <PlayButton
      label={playing ? `Pause ${name}` : `Play ${name}`}
      playing={playing}
      disabled={tracks.length === 0}
      onClick={() =>
        queued ? player.togglePlay() : player.dispatch({ type: "playNow", tracks, start: 0, loop })
      }
    />
  );
}

/** Turn shuffle on and play the list from a random song, over and over. */
export function ShufflePlayButton({ player, tracks, name }: Omit<Props, "loop">) {
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={`Shuffle play ${name}`}
      title="Shuffle play"
      disabled={tracks.length === 0}
      onClick={() => {
        player.dispatch({ type: "shuffle", on: true });
        player.dispatch({
          type: "playNow",
          tracks,
          start: Math.floor(Math.random() * tracks.length),
          loop: true,
        });
      }}
    >
      <ShuffleIcon />
    </button>
  );
}

/** The menu of Liked songs, Downloaded or Local files. Unlike a playlist, they keep their name. */
export function ListMenu({ list, name }: { list: SongList; name: string }) {
  return (
    <Menu
      label={`More options for ${name}`}
      className="icon-btn"
      icon={<MoreIcon />}
      menuLabel={`${name} options`}
      width={220}
    >
      {(close) => <RadioItem source={{ from: "list", id: list, name }} close={close} />}
    </Menu>
  );
}
