import type { Track } from "@looptone/core";
import { useLibrary } from "../library/useLibrary";
import { HeartIcon } from "./Icons";

/** The heart: red and filled when the song is in Liked songs. */
export function LikeButton({ track }: { track: Track }) {
  const { isLiked, toggleLike } = useLibrary();
  const liked = isLiked(track.videoId);
  return (
    <button
      type="button"
      className="icon-btn like-btn"
      aria-pressed={liked}
      aria-label={
        liked ? `Remove ${track.title} from liked songs` : `Add ${track.title} to liked songs`
      }
      onClick={() => toggleLike(track)}
    >
      <HeartIcon filled={liked} />
    </button>
  );
}
