import type { Track } from "@looptone/core";
import { isQueued } from "../library/order";
import { useAudioState } from "../player/useAudioState";
import type { Player } from "../player/usePlayer";
import { ShuffleIcon } from "./Icons";
import { PlayButton } from "./PlayButton";

type Props = { player: Player; tracks: readonly Track[]; name: string };

/**
 * A list's pink play button. While the queue holds this list it pauses and resumes; otherwise it
 * plays the list from the top. Kept apart so the playback clock re-renders only this button.
 */
export function ListPlayButton({ player, tracks, name }: Props) {
  const audio = useAudioState(player.audio);
  const { queue, suggested } = player.state;
  const queued = isQueued(
    queue.items.filter((t) => !suggested.has(t)),
    tracks,
  );
  const playing = queued && !audio.paused;
  return (
    <PlayButton
      label={playing ? `Pause ${name}` : `Play ${name}`}
      playing={playing}
      disabled={tracks.length === 0}
      onClick={() =>
        queued ? player.togglePlay() : player.dispatch({ type: "playNow", tracks, start: 0 })
      }
    />
  );
}

/** Turn shuffle on and play the list from a random song. */
export function ShufflePlayButton({ player, tracks, name }: Props) {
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
        });
      }}
    >
      <ShuffleIcon />
    </button>
  );
}
