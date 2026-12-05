import { currentLine, type LyricLine, type Lyrics, type TrackId } from "@looptone/core";
import { type ReactNode, useEffect, useRef } from "react";
import { InfoIcon, NoteIcon } from "../components/Icons";
import { useLoad } from "../useLoad";

/** The server always answers with one of the 5 states. A failed request means no connection. */
async function fetchLyrics(id: string): Promise<Lyrics> {
  const res = await fetch(`/api/lyrics/${encodeURIComponent(id)}`);
  return res.ok ? ((await res.json()) as Lyrics) : { kind: "none" };
}

/** After the user scrolls the lyrics, they stay where the user put them for this long. */
const HOLD_SCROLL_MS = 4000;

type Props = {
  trackId: TrackId;
  /** Where the song is now. */
  positionMs: number;
  onSeek: (ms: number) => void;
};

/** The right half of Now Playing: the song's lyrics, or a message that says why there are none. */
export function LyricsPanel({ trackId, positionMs, onSeek }: Props) {
  const [load] = useLoad(trackId, fetchLyrics);
  const lyrics: Lyrics | null =
    load.status === "ready" ? load.data : load.status === "error" ? { kind: "offline" } : null;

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
        <Message icon={<NoteIcon size={28} />} title="Instrumental">
          No words in this one. Just listen.
        </Message>
      );
    case "none":
      return (
        <Message icon={<NoLyricsIcon />} title="No lyrics for this song yet">
          Looptone checks again the next time you play it.
        </Message>
      );
    case "offline":
      return (
        <Message icon={<OfflineIcon />} title="Lyrics need a connection">
          Download a song and its lyrics come with it.
        </Message>
      );
  }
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
    const line = list.children[Math.max(0, now)] as HTMLElement | undefined;
    if (!line) return;
    const top = line.offsetTop - list.clientHeight / 2 + line.clientHeight / 2;
    list.scrollTo({ top, behavior: "smooth" });
  }, [now]);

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
      <span className="np-credit">Lyrics from LRCLIB · Click a line to jump to it</span>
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
