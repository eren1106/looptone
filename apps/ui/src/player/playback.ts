import { current, type Playback, type PlayerCommand } from "@looptone/core";
import { useAudioState } from "./useAudioState";
import type { Player } from "./usePlayer";

/** What plays on the player in this window. Re-renders as the song plays. */
export function usePlayback(player: Player): Playback {
  const track = current(player.state.queue);
  const now = useAudioState(player.audio);
  return {
    track,
    playing: !now.paused,
    positionMs: now.currentMs,
    durationMs: now.durationMs || track?.durationMs || 0,
    volume: now.muted ? 0 : now.volume,
  };
}

/** Do what another window or device asked, on the player in this window. `from` names a device. */
export function obey(player: Player, command: PlayerCommand, from?: string): void {
  switch (command.type) {
    case "toggle":
      player.togglePlay();
      break;
    case "next":
      player.dispatch({ type: "next" });
      break;
    case "previous":
      player.previous();
      break;
    case "seek":
      player.audio.currentTime = command.positionMs / 1000;
      break;
    case "volume":
      player.audio.volume = command.volume;
      player.audio.muted = false;
      break;
    case "play":
      player.dispatch({ type: "playNow", tracks: command.tracks, start: command.start });
      break;
    case "add":
      player.dispatch({ type: "append", tracks: command.tracks, ...(from ? { by: from } : {}) });
  }
}
