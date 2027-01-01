import { currentLine, type LyricLine, type Lyrics, type TrackId } from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef } from "react";
import { ChevronDownIcon, InfoIcon, NoteIcon } from "../components/Icons";
import { touchScreen } from "../platform";
import { queries } from "../queries";

/** After the user scrolls the lyrics, they stay where the user put them for this long. */
const HOLD_SCROLL_MS = 4000;

/** What to say when a song has no words to show. */
const NO_WORDS = {
  instrumental: "Instrumental",
  none: "No lyrics for this song yet",
  offline: "Lyrics need a connection",
};

type Props = {
  trackId: TrackId;
  /** Where the song is now. */
  positionMs: number;
  onSeek: (ms: number) => void;
};

/** The right half of Now Playing: the song's lyrics, or a message that says why there are none. */
export function LyricsPanel({ trackId, positionMs, onSeek }: Props) {
  const lyrics: Lyrics | null = useQuery(queries.lyrics(trackId)).data ?? null;

  if (!lyrics) return <p className="np-finding">Finding the lyrics…</p>;
  switch (lyrics.kind) {
    case "synced":
      return <SyncedLyrics lines={lyrics.lines} positionMs={positionMs} onSeek={onSeek} />;
    case "plain":
      return (
        <>
          <span className="np-note">
            <InfoIcon size={16} />
            These lyrics aren't synced to the song.
          </span>
          <div className="np-plain scroll">
            {lyrics.lines.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat, and never move.
              <p key={i}>{line || " "}</p>
            ))}
          </div>
          <span className="np-credit">Lyrics from LRCLIB</span>
        </>
      );
    case "instrumental":
      return (
        <Message icon={<NoteIcon size={28} />} title={NO_WORDS.instrumental}>
          No words in this one. Just listen.
        </Message>
      );
    case "none":
      return (
        <Message icon={<NoLyricsIcon />} title={NO_WORDS.none}>
          Looptone checks again the next time you play it.
        </Message>
      );
    case "offline":
      return (
        <Message icon={<OfflineIcon />} title={NO_WORDS.offline}>
          Download a song and its lyrics come with it.
        </Message>
      );
  }
}

/**
 * On a phone, under the song: the line sung now and the next one. Pressing them opens the lyrics.
 * Without words to show, a quiet note says why.
 */
export function LyricsStrip({
  trackId,
  positionMs,
  onOpen,
}: {
  trackId: TrackId;
  positionMs: number;
  onOpen: () => void;
}) {
  const lyrics: Lyrics | null = useQuery(queries.lyrics(trackId)).data ?? null;

  if (!lyrics) return <p className="np-strip np-strip-note">Finding the lyrics…</p>;
  if (lyrics.kind !== "synced" && lyrics.kind !== "plain")
    return <p className="np-strip np-strip-note">{NO_WORDS[lyrics.kind]}</p>;

  const synced = lyrics.kind === "synced";
  // Before the first line, and where a line has no words, there is only music.
  const at = synced ? currentLine(lyrics.lines, positionMs) : 0;
  const [first, second] = synced
    ? [at, at + 1].map((i) => (i < lyrics.lines.length ? lyrics.lines[i]?.text || "♪" : ""))
    : lyrics.lines.filter(Boolean);
  return (
    <button type="button" className="np-strip" onClick={onOpen}>
      <span className="sr-only">Open the lyrics: </span>
      {/* A new key for each line, so it slides in. */}
      <span key={at} className="np-strip-words">
        {/* Words that aren't synced are never lit: nobody knows if they are being sung. */}
        <span className={synced ? "np-strip-now" : "np-strip-next ellipsis"}>{first}</span>
        <span className="np-strip-next ellipsis">{second}</span>
      </span>
      <ChevronDownIcon size={24} />
    </button>
  );
}

function centre(list: HTMLElement, at: number, behavior: ScrollBehavior): void {
  const line = list.children[Math.max(0, at)] as HTMLElement | undefined;
  if (!line) return;
  const top = line.offsetTop - list.clientHeight / 2 + line.clientHeight / 2;
  list.scrollTo({ top, behavior });
}

function SyncedLyrics({
  lines,
  positionMs,
  onSeek,
}: {
  lines: readonly LyricLine[];
  positionMs: number;
  onSeek: (ms: number) => void;
}) {
  const now = currentLine(lines, positionMs);
  const box = useRef<HTMLDivElement>(null);
  const userScrolledAt = useRef(0);

  // Keep the current line in the middle, unless the user is reading elsewhere.
  useEffect(() => {
    const list = box.current;
    if (!list || Date.now() - userScrolledAt.current < HOLD_SCROLL_MS) return;
    centre(list, now, "smooth");
  }, [now]);

  // The lyrics open at the current line, and stay on it when the phone turns.
  const nowRef = useRef(now);
  nowRef.current = now;
  useEffect(() => {
    const list = box.current;
    if (!list) return;
    const recentre = (behavior: ScrollBehavior) => {
      if (Date.now() - userScrolledAt.current >= HOLD_SCROLL_MS)
        centre(list, nowRef.current, behavior);
    };
    const sized = new ResizeObserver(() => {
      // Closed on a phone: they open at the current line, wherever the user had scrolled to.
      if (list.clientHeight === 0) userScrolledAt.current = 0;
      else recentre("instant");
    });
    // Lines grow and shrink over a moment, which moves the current one off the middle.
    const onGrown = (e: TransitionEvent) => {
      if (e.propertyName === "font-size") recentre("smooth");
    };
    sized.observe(list);
    list.addEventListener("transitionend", onGrown);
    return () => {
      sized.disconnect();
      list.removeEventListener("transitionend", onGrown);
    };
  }, []);

  useEffect(() => {
    const list = box.current;
    if (!list) return;
    const hold = () => {
      userScrolledAt.current = Date.now();
    };
    const events = ["wheel", "touchmove", "keydown"];
    for (const name of events) list.addEventListener(name, hold, { passive: true });
    return () => {
      for (const name of events) list.removeEventListener(name, hold);
    };
  }, []);

  return (
    <>
      <div ref={box} className="np-synced scroll">
        {lines.map((line, i) => (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat, and never move.
            key={i}
            type="button"
            className={`np-line${i === now ? " np-now" : i < now ? " np-past" : ""}`}
            aria-current={i === now}
            onClick={() => {
              userScrolledAt.current = 0;
              onSeek(line.ms);
            }}
          >
            {line.text || "♪"}
          </button>
        ))}
      </div>
      <span className="np-credit">
        Lyrics from LRCLIB · {touchScreen ? "Tap" : "Click"} a line to jump to it
      </span>
    </>
  );
}

function Message({ icon, title, children }: { icon: ReactNode; title: string; children: string }) {
  return (
    <div className="np-message">
      <span className="np-message-icon">{icon}</span>
      <h2>{title}</h2>
      <p>{children}</p>
    </div>
  );
}

const NoLyricsIcon = () => (
  <svg className="ic" viewBox="0 0 24 24" width={28} height={28} aria-hidden="true">
    <path d="M4 6h16M4 12h10M4 18h7" />
    <path d="m15 15 6 6M21 15l-6 6" />
  </svg>
);

const OfflineIcon = () => (
  <svg className="ic" viewBox="0 0 24 24" width={28} height={28} aria-hidden="true">
    <path d="M2 8.8a15 15 0 0 1 4.2-2.6M10.7 5.1A15 15 0 0 1 22 8.8M5 12.5a10 10 0 0 1 5.2-2.7M16.8 10.9A10 10 0 0 1 19 12.5M8.5 16.1a5 5 0 0 1 7 0M12 20h.01M3 3l18 18" />
  </svg>
);
