// YouTube links pasted into the search box: a playlist to import, or one song to show.
import { parseVideoId, type VideoId } from "./types";

/** Everything that can stop a pasted link, from reading the link to reading YouTube. */
export type LinkProblem =
  | "mix"
  | "liked"
  | "other-link"
  | "private"
  | "no-playlist"
  | "no-song"
  | "empty"
  | "youtube"
  | "offline";

/** What the user reads for each problem: why it happened, then what to do. */
export const LINK_PROBLEMS: Record<LinkProblem, { why: string; fix: string }> = {
  mix: {
    why: "Automatic mixes can't be imported.",
    fix: "YouTube makes them for each person and they never end. Paste the link of a playlist instead.",
  },
  liked: {
    why: 'Your "Liked videos" list is private.',
    fix: "Looptone has no YouTube sign-in, so it can't read it. Copy the songs into a playlist on YouTube, make it unlisted, and paste its link.",
  },
  "other-link": {
    why: "This link isn't a song or a playlist.",
    fix: "Paste the link of a song or a playlist from YouTube.",
  },
  private: {
    why: "This playlist is private.",
    fix: "Make it unlisted on YouTube, then paste the link again.",
  },
  "no-playlist": {
    why: "This playlist doesn't exist.",
    fix: "Check the link, or copy it again from YouTube.",
  },
  "no-song": {
    why: "This song isn't available on YouTube.",
    fix: "It may be deleted or blocked. Search for it by name instead.",
  },
  empty: {
    why: "None of the songs in this playlist can be played.",
    fix: "They were deleted or blocked. Try another playlist.",
  },
  youtube: {
    why: "Couldn't read this from YouTube.",
    fix: "Check your internet connection, then paste the link again.",
  },
  offline: {
    why: "Couldn't reach the Looptone server.",
    fix: "Check that it is running, then paste the link again.",
  },
};

/** The body of a failed link request: GET /api/import/preview and GET /api/song/:id. */
export type LinkFailure = { error: string; problem: LinkProblem };

export const isLinkProblem = (value: unknown): value is LinkProblem =>
  typeof value === "string" && Object.hasOwn(LINK_PROBLEMS, value);

/** The problem as one line: why, then what to do. */
export const problemText = (problem: LinkProblem): string =>
  `${LINK_PROBLEMS[problem].why} ${LINK_PROBLEMS[problem].fix}`;

/** A list the link names that Looptone cannot read without a YouTube sign-in or at all. */
export type ListRefusal = "mix" | "liked";

export type YoutubeLink =
  | { kind: "playlist"; listId: string }
  /** `refused`: the link also named a list that cannot be imported, such as the mix the song played in. */
  | { kind: "song"; videoId: VideoId; refused?: ListRefusal }
  | { kind: "refused"; reason: ListRefusal | "other-link" };

const HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);
const LIST_ID = /^[A-Za-z0-9_-]{2,128}$/;
/** youtube.com/shorts/<id> and youtube.com/embed/<id> name one video in the path. */
const VIDEO_PATH = /^\/(?:shorts|embed|live)\/([^/]+)/;
/** Curated YouTube Music playlists start with RDCLAK and hold a fixed list; other RD ids are mixes. */
const CURATED = "RDCLAK";
const LIKED = new Set(["LL", "LM"]);

/** Parse untrusted input into a playlist id Looptone can read. Null for another shape, a mix or a liked list. */
export function parseListId(value: string): string | null {
  return LIST_ID.test(value) && !refusal(value) ? value : null;
}

function refusal(listId: string): ListRefusal | null {
  if (LIKED.has(listId)) return "liked";
  if (listId.startsWith("RD") && !listId.startsWith(CURATED)) return "mix";
  return null;
}

function videoIn(url: URL): VideoId | null {
  if (url.hostname === "youtu.be") return parseVideoId(url.pathname.slice(1));
  if (url.pathname === "/watch") return parseVideoId(url.searchParams.get("v") ?? "");
  return parseVideoId(VIDEO_PATH.exec(url.pathname)?.[1] ?? "");
}

/**
 * Read text from the search box as a YouTube link. Null means it is not one, and stays a search.
 * A link with a playlist imports the playlist; a link with only a video shows that song.
 */
export function parseYoutubeLink(text: string): YoutubeLink | null {
  const raw = text.trim();
  if (!raw || /\s/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!HOSTS.has(url.hostname)) return null;

  const listParam = url.searchParams.get("list") ?? "";
  const listId = LIST_ID.test(listParam) ? listParam : null;
  const refused = listId ? refusal(listId) : null;
  const videoId = videoIn(url);
  if (listId && !refused) return { kind: "playlist", listId };
  if (videoId) return refused ? { kind: "song", videoId, refused } : { kind: "song", videoId };
  return { kind: "refused", reason: refused ?? "other-link" };
}
