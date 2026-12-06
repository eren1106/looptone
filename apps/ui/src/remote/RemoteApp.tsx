import {
  NOTHING_PLAYING,
  type Playback,
  type PlayerCommand,
  type PlaylistId,
  type QueuedSong,
  type Track,
  type TrackId,
} from "@looptone/core";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Cover } from "../components/Cover";
import {
  BackIcon,
  LibraryIcon,
  Logo,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  SearchIcon,
  VolumeIcon,
} from "../components/Icons";
import { PlayButton } from "../components/PlayButton";
import { LikedCover, PlaylistCover } from "../components/PlaylistCover";
import { SeekBar, sliderFill } from "../components/SeekBar";
import { LoadError, Loading } from "../components/Status";
import { Toast, useToast } from "../components/Toast";
import { TrackList } from "../components/TrackList";
import { artistNames, songCount } from "../format";
import { LIKED_NAME } from "../library/arrange";
import { DownloadsProvider } from "../library/useDownloads";
import { LibraryProvider, useLibrary } from "../library/useLibrary";
import { AddToQueueContext } from "../player/addToQueue";
import type { PlayerAction } from "../player/player";
import { type Navigation, NavigationContext, type Route } from "../route";
import { AlbumScreen } from "../screens/Album";
import { ArtistScreen } from "../screens/Artist";
import { type FocusRequest, SearchScreen } from "../screens/Search";
import { deviceName } from "./device";
import { useRoom } from "./useRoom";
import "./remote.css";

type Tab = "playing" | "search" | "library";
type Room = { player: string | null; remotes: string[] };
/** The player's last report and when it came: the position moves on from there while it plays. */
type Heard = { playback: Playback; at: number };

const NAME = deviceName();
const TAB_ROOT: Record<Tab, Route> = {
  playing: { name: "home" },
  search: { name: "search" },
  library: { name: "library" },
};

/** Where the song is now: the last report, moved on by the time since, while it plays. */
function useLivePosition({ playback, at }: Heard): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!playback.playing) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [playback.playing]);
  if (!playback.playing) return playback.positionMs;
  const moved = playback.positionMs + Math.max(0, now - at);
  return playback.durationMs ? Math.min(moved, playback.durationMs) : moved;
}

type Props = {
  /** Play the music on this phone instead, when no other device plays it. */
  onPlayHere: () => void;
};

/**
 * A phone on the home network: it plays nothing itself. It shows what plays on the computer,
 * drives it, and adds songs from search and the library to the queue everyone shares.
 */
export function RemoteApp({ onPlayHere }: Props) {
  const [toast, notify, dismissToast] = useToast();
  const [room, setRoom] = useState<Room | null>(null);
  const [heard, setHeard] = useState<Heard>({ playback: NOTHING_PLAYING, at: Date.now() });
  const [upNext, setUpNext] = useState<QueuedSong[]>([]);
  const { connected, send } = useRoom({
    hello: { type: "hello", role: "remote", name: NAME },
    onMessage: (message) => {
      if (message.type === "room") setRoom(message);
      else if (message.type === "playback")
        setHeard({ playback: message.playback, at: Date.now() });
      else if (message.type === "queue") setUpNext(message.upNext);
    },
  });
  const player = connected ? (room?.player ?? null) : null;

  // Turning home network access off and on unpairs every phone. Such a phone pairs again.
  useEffect(() => {
    if (connected) return;
    const timer = setTimeout(() => {
      fetch("/api/likes").then(
        (res) => res.status === 401 && location.assign("/pair"),
        () => {},
      );
    }, 4000);
    return () => clearTimeout(timer);
  }, [connected]);

  const command = (c: PlayerCommand): boolean => {
    if (!player) {
      notify("Looptone isn't open on your computer. Open it there first.", "error");
      return false;
    }
    send({ type: "command", command: c });
    return true;
  };
  const play = (tracks: readonly Track[], start: number) => {
    const track = tracks[start];
    if (track && command({ type: "play", tracks: [...tracks], start }))
      notify(`Playing "${track.title}" on ${player}`);
  };
  const add = (tracks: Track[]) => {
    if (!command({ type: "add", tracks })) return;
    notify(tracks.length === 1 ? `Added "${tracks[0]?.title}" to the queue` : "Added to the queue");
  };
  // Search speaks in player actions: the two a remote can send become commands.
  const dispatch = (action: PlayerAction) => {
    if (action.type === "playNow") play(action.tracks, action.start);
    else if (action.type === "append") add([...action.tracks]);
  };

  const [tab, setTab] = useState<Tab>("playing");
  const [stacks, setStacks] = useState<Record<Tab, Route[]>>({
    playing: [TAB_ROOT.playing],
    search: [TAB_ROOT.search],
    library: [TAB_ROOT.library],
  });
  const stack = stacks[tab];
  const route = stack.at(-1) ?? TAB_ROOT[tab];
  const main = useRef<HTMLElement>(null);
  /** Screens open on top of the current tab's, as on the computer. */
  const navigation = useMemo<Navigation>(() => {
    const change = (next: (stack: Route[]) => Route[]) => {
      setStacks((all) => ({ ...all, [tab]: next(all[tab]) }));
      main.current?.scrollTo(0, 0);
    };
    return {
      open: (to) => change((s) => [...s, to]),
      replace: (to) => change((s) => [...s.slice(0, -1), to]),
      forget: (id) => change((s) => s.filter((r) => !(r.name === "playlist" && r.id === id))),
    };
  }, [tab]);

  const [query, setQuery] = useState("");
  const [focus] = useState<FocusRequest>({ selectAll: false });
  const nowPlaying = heard.playback.track?.id ?? null;

  const screen = (): ReactNode => {
    switch (route.name) {
      case "home":
        return (
          <NowPlayingCard
            connected={connected}
            player={player}
            heard={heard}
            upNext={upNext}
            command={command}
            onSeek={(positionMs) =>
              setHeard(({ playback }) => ({
                playback: { ...playback, positionMs },
                at: Date.now(),
              }))
            }
            onPlayHere={onPlayHere}
          />
        );
      case "search":
        return (
          <SearchScreen
            query={query}
            onQuery={setQuery}
            focus={focus}
            nowPlaying={nowPlaying}
            dispatch={dispatch}
            onNavigate={navigation.open}
            notify={notify}
          />
        );
      case "artist":
        return (
          <ArtistScreen
            key={route.id}
            id={route.id}
            nowPlaying={nowPlaying}
            onPlay={play}
            onNavigate={navigation.open}
          />
        );
      case "album":
        return <AlbumScreen key={route.id} id={route.id} nowPlaying={nowPlaying} onPlay={play} />;
      case "library":
        return <LibraryList onOpen={navigation.open} />;
      case "liked":
        return <LikedList nowPlaying={nowPlaying} onPlay={play} />;
      case "playlist":
        return <PlaylistList key={route.id} id={route.id} nowPlaying={nowPlaying} onPlay={play} />;
      default:
        return (
          <p className="status muted">This screen is on the computer. Use Search or Library.</p>
        );
    }
  };

  const tabButton = (to: Tab, label: string, icon: ReactNode) => (
    <button
      type="button"
      className="remote-tab"
      aria-current={tab === to ? "page" : undefined}
      onClick={() => {
        // A second tap on the open tab goes back to its first screen.
        if (tab === to) setStacks((all) => ({ ...all, [to]: [TAB_ROOT[to]] }));
        setTab(to);
        main.current?.scrollTo(0, 0);
      }}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <LibraryProvider notify={notify}>
      <DownloadsProvider notify={notify}>
        <NavigationContext.Provider value={navigation}>
          <AddToQueueContext.Provider value={add}>
            <div className="remote">
              <header className="remote-head">
                <Logo />
                <span className="remote-where">
                  {player && <span className="remote-dot" />}
                  {player ? `Playing on ${player}` : connected ? "No player" : "Connecting…"}
                </span>
              </header>
              <main ref={main} className="remote-main scroll">
                {stack.length > 1 && (
                  <button
                    type="button"
                    className="back-btn"
                    onClick={() => setStacks((all) => ({ ...all, [tab]: stack.slice(0, -1) }))}
                  >
                    <BackIcon />
                    Back
                  </button>
                )}
                {screen()}
              </main>
              {tab !== "playing" && player && heard.playback.track && (
                <MiniBar
                  playback={heard.playback}
                  onToggle={() => command({ type: "toggle" })}
                  onOpen={() => setTab("playing")}
                />
              )}
              <nav className="remote-tabs" aria-label="Main">
                {tabButton("playing", "Playing", <PlayIcon size={20} />)}
                {tabButton("search", "Search", <SearchIcon />)}
                {tabButton("library", "Library", <LibraryIcon />)}
              </nav>
              <Toast message={toast} onDismiss={dismissToast} />
            </div>
          </AddToQueueContext.Provider>
        </NavigationContext.Provider>
      </DownloadsProvider>
    </LibraryProvider>
  );
}

type CardProps = {
  connected: boolean;
  player: string | null;
  heard: Heard;
  upNext: QueuedSong[];
  command: (c: PlayerCommand) => boolean;
  onSeek: (positionMs: number) => void;
  onPlayHere: () => void;
};

/** What plays on the computer, its controls, and the queue everyone adds to. */
function NowPlayingCard({
  connected,
  player,
  heard,
  upNext,
  command,
  onSeek,
  onPlayHere,
}: CardProps) {
  const positionMs = useLivePosition(heard);
  const { track, playing, durationMs, volume } = heard.playback;
  /** The volume the user is dragging to, until the player's report catches up. */
  const [dragVolume, setDragVolume] = useState<number | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(settle.current), []);
  const shownVolume = dragVolume ?? volume;

  if (!connected)
    return (
      <div className="status">
        <p className="status-title">Connecting to your computer…</p>
        <p className="muted">
          Check that Looptone is open there and this phone is on the same Wi-Fi.
        </p>
      </div>
    );

  if (!player)
    return (
      <div className="status remote-empty">
        <p className="status-title">Looptone isn't open on your computer</p>
        <p className="muted">Open it there to control the music from this phone.</p>
        <button type="button" className="remote-here" onClick={onPlayHere}>
          Play on this phone instead
        </button>
      </div>
    );

  return (
    <section className="remote-now" aria-label="Now playing">
      <div className="remote-cover">
        {track ? <Cover src={track.artworkUrl} seed={track.id} radius={12} /> : null}
      </div>
      <div className="remote-now-text">
        <h1 className="remote-title ellipsis">{track ? track.title : "Nothing playing"}</h1>
        <p className="track-artist ellipsis">
          {track ? artistNames(track) : "Find a song in Search, or open your Library."}
        </p>
      </div>
      <SeekBar
        active={track !== null}
        positionMs={positionMs}
        durationMs={durationMs}
        onSeek={(ms) => {
          if (command({ type: "seek", positionMs: ms })) onSeek(ms);
        }}
      />
      <div className="controls remote-controls">
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous"
          disabled={!track}
          onClick={() => command({ type: "previous" })}
        >
          <PreviousIcon />
        </button>
        <button
          type="button"
          className="play-btn remote-play"
          aria-label={playing ? "Pause" : "Play"}
          disabled={!track}
          onClick={() => command({ type: "toggle" })}
        >
          {playing ? <PauseIcon size={28} /> : <PlayIcon size={28} />}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Next"
          disabled={!track}
          onClick={() => command({ type: "next" })}
        >
          <NextIcon />
        </button>
      </div>
      <label className="remote-volume">
        <VolumeIcon muted={shownVolume === 0} />
        <span className="sr-only">Volume on {player}</span>
        <input
          type="range"
          className="slider"
          min={0}
          max={100}
          value={Math.round(shownVolume * 100)}
          style={sliderFill(shownVolume)}
          onChange={(e) => {
            const next = Number(e.target.value) / 100;
            setDragVolume(next);
            command({ type: "volume", volume: next });
            clearTimeout(settle.current);
            settle.current = setTimeout(() => setDragVolume(null), 1000);
          }}
        />
      </label>

      <div className="remote-queue">
        <h2 className="remote-section">Up next</h2>
        {upNext.length === 0 ? (
          <p className="muted">
            Nothing queued. Add songs with the queue button in Search or your Library.
          </p>
        ) : (
          <ol className="remote-queue-list">
            {upNext.map(({ track: song, addedBy }, i) => (
              // A song can be queued twice, and a row holds no state: its place is its key.
              // biome-ignore lint/suspicious/noArrayIndexKey: see above.
              <li key={i} className="qrow-main">
                <Cover src={song.artworkUrl} seed={song.id} size={44} />
                <span className="track-text">
                  <span className="track-title ellipsis">{song.title}</span>
                  <span className="track-artist ellipsis">{artistNames(song)}</span>
                  {addedBy && (
                    <span className="why ellipsis">
                      Added by {addedBy === NAME ? `you (${addedBy})` : addedBy}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

/** What plays, above the tabs, while the phone shows another screen. Tap it for the controls. */
function MiniBar({
  playback,
  onToggle,
  onOpen,
}: {
  playback: Playback;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const { track, playing } = playback;
  if (!track) return null;
  return (
    <div className="remote-mini">
      <button type="button" className="remote-mini-main" onClick={onOpen}>
        <Cover src={track.artworkUrl} seed={track.id} size={40} />
        <span className="track-text">
          <span className="track-title ellipsis">{track.title}</span>
          <span className="track-artist ellipsis">{artistNames(track)}</span>
        </span>
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={playing ? "Pause" : "Play"}
        onClick={onToggle}
      >
        {playing ? <PauseIcon size={22} /> : <PlayIcon size={22} />}
      </button>
    </div>
  );
}

/** Liked songs and the playlists, to open one and play from it. */
function LibraryList({ onOpen }: { onOpen: (route: Route) => void }) {
  const { state, reload } = useLibrary();
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <LoadError what="your library" onRetry={reload} />;
  return (
    <section className="remote-library" aria-label="Library">
      <h1 className="remote-section">Library</h1>
      <button type="button" className="nav nav-playlist" onClick={() => onOpen({ name: "liked" })}>
        <LikedCover size={48} />
        <span className="nav-text">
          <span className="nav-name ellipsis">{LIKED_NAME}</span>
          <span className="nav-sub">{songCount(state.likes.length)}</span>
        </span>
      </button>
      {state.playlists.map((p) => (
        <button
          key={p.id}
          type="button"
          className="nav nav-playlist"
          onClick={() => onOpen({ name: "playlist", id: p.id })}
        >
          <PlaylistCover covers={p.covers} songs={p.trackIds.length} seed={p.id} size={48} />
          <span className="nav-text">
            <span className="nav-name ellipsis">{p.name}</span>
            <span className="nav-sub">{songCount(p.trackIds.length)}</span>
          </span>
        </button>
      ))}
    </section>
  );
}

type ListProps = {
  nowPlaying: TrackId | null;
  onPlay: (tracks: readonly Track[], start: number) => void;
};

function SongList({
  name,
  tracks,
  nowPlaying,
  onPlay,
}: ListProps & { name: string; tracks: Track[] }) {
  return (
    <section className="remote-list" aria-label={name}>
      <div className="remote-list-head">
        <h1 className="remote-section ellipsis">{name}</h1>
        <PlayButton
          label={`Play ${name}`}
          disabled={tracks.length === 0}
          onClick={() => onPlay(tracks, 0)}
        />
      </div>
      {tracks.length === 0 ? (
        <p className="muted">No songs here yet.</p>
      ) : (
        <TrackList tracks={tracks} nowPlaying={nowPlaying} onPlay={(i) => onPlay(tracks, i)} />
      )}
    </section>
  );
}

function LikedList(props: ListProps) {
  const { state, reload } = useLibrary();
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <LoadError what="your liked songs" onRetry={reload} />;
  return <SongList {...props} name={LIKED_NAME} tracks={state.likes.map((l) => l.track)} />;
}

function PlaylistList({ id, ...props }: ListProps & { id: PlaylistId }) {
  const { state, loadPlaylist } = useLibrary();
  const [load, setLoad] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt asks for the playlist again.
  useEffect(() => {
    let live = true;
    setLoad("loading");
    loadPlaylist(id).then((result) => live && setLoad(result));
    return () => {
      live = false;
    };
  }, [id, loadPlaylist, attempt]);
  const playlist = state.details.get(id);
  if (load === "error")
    return <LoadError what="this playlist" onRetry={() => setAttempt((n) => n + 1)} />;
  if (load === "missing") return <p className="status muted">This playlist was deleted.</p>;
  if (!playlist) return <Loading />;
  return <SongList {...props} name={playlist.name} tracks={playlist.tracks.map((t) => t.track)} />;
}
