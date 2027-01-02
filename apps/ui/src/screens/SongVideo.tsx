import type { VideoId } from "@looptone/core";
import { useEffect, useRef } from "react";
import type { PlayerAudio } from "../player/output";

/** The video jumps to the song only when it drifts this far, so that it never stutters. */
const MAX_DRIFT_S = 0.3;

/** Audio events after which the video may have to catch up. */
const FOLLOW = ["play", "pause", "playing", "seeked", "timeupdate"];

type Props = {
  videoId: VideoId;
  audio: PlayerAudio;
  /** The video can't load: offline, or YouTube has no picture for it. */
  onFail: () => void;
};

/** The song's video, muted, kept on the song's time. The sound stays with the player. */
export function SongVideo({ videoId, audio, onFail }: Props) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const follow = () => {
      if (video.readyState === HTMLMediaElement.HAVE_NOTHING || video.seeking) return;
      // While the video waits for data it falls behind; jumping then would only wait again.
      const ready = video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
      if (ready && Math.abs(video.currentTime - audio.currentTime) > MAX_DRIFT_S)
        video.currentTime = audio.currentTime;
      if (audio.paused) video.pause();
      else if (video.paused) video.play().catch(() => {});
    };
    for (const name of FOLLOW) audio.addEventListener(name, follow);
    video.addEventListener("loadedmetadata", follow);
    return () => {
      for (const name of FOLLOW) audio.removeEventListener(name, follow);
      video.removeEventListener("loadedmetadata", follow);
    };
  }, [audio]);

  return (
    <video
      ref={ref}
      className="np-video"
      src={`/video/${videoId}`}
      muted
      playsInline
      preload="auto"
      disablePictureInPicture
      onError={onFail}
    />
  );
}
