import { current, type Track } from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackIcon } from "./components/Icons";
import { PhoneDock } from "./components/PhoneDock";
import { PlayerBar } from "./components/PlayerBar";
import { QueuePanel } from "./components/QueuePanel";
import { Sidebar } from "./components/Sidebar";
import { Toast, useToast } from "./components/Toast";
import { DownloadsProvider } from "./library/useDownloads";
import { LibraryProvider } from "./library/useLibrary";
import { MiniBroadcast } from "./mini/channel";
import { inDesktopApp, MiniPip, useMiniPlayer } from "./mini/useMiniPlayer";
import { type CurrentSong, usePaused } from "./player/nowPlaying";
import { RadioContext } from "./player/radio";
import { usePlayer } from "./player/usePlayer";
import { queries } from "./queries";
import { type Navigation, NavigationContext, type Route } from "./route";
import { AlbumScreen } from "./screens/Album";
import { ArtistScreen } from "./screens/Artist";
import { DownloadedScreen } from "./screens/Downloaded";
import { HomeScreen } from "./screens/Home";
import { LibraryScreen } from "./screens/Library";
import { LikedScreen } from "./screens/Liked";
import { LocalFilesScreen } from "./screens/LocalFiles";
import { MixScreen } from "./screens/Mix";
import { NowPlaying } from "./screens/NowPlaying";
import { PlaylistScreen } from "./screens/Playlist";
import { type FocusRequest, SearchScreen } from "./screens/Search";
import { SettingsScreen } from "./screens/Settings";
import { FirstTaste, TasteScreen } from "./screens/Taste";
import { Welcome } from "./screens/Welcome";
import { YearScreen } from "./screens/Year";
import { hasStarted, markStarted } from "./storage";

const HOME: Route = { name: "home" };

export function App() {
  const [toast, notify, dismissToast] = useToast();
  // Null until the owner saved or skipped the first-launch picks. If the server is down, the app
  // goes on without asking: its screens say what is wrong.
  const taste = useQuery(queries.taste());
  const player = usePlayer(notify);
  const mini = useMiniPlayer(notify);
  const playingId = current(player.state.queue)?.id ?? null;
  const paused = usePaused(player.audio);
  const nowPlaying = useMemo<CurrentSong | null>(
    () => (playingId ? { id: playingId, paused } : null),
    [playingId, paused],
  );
  const [queueOpen, setQueueOpen] = useState(true);
  /** Now Playing covers the screens until it is closed or the user goes to another screen. */
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const showNowPlaying = lyricsOpen && playingId !== null;
  const closeNowPlaying = useCallback(() => setLyricsOpen(false), []);

  /** A song has played on this device, ever. Until then the first-launch screen shows. */
  const [started, setStarted] = useState(hasStarted);
  /** The user typed on the first-launch screen and moved on to Search, this visit only. */
  const [typed, setTyped] = useState(false);
  useEffect(() => {
    if (started || !playingId) return;
    markStarted();
    setStarted(true);
  }, [started, playingId]);
  const showWelcome = !started && !typed && !playingId;

  /** Screens the user opened, newest last. The sidebar starts a new history; Back pops one. */
  const [history, setHistory] = useState<Route[]>([HOME]);
  const route = history.at(-1) ?? HOME;
  const main = useRef<HTMLElement>(null);
  const go = useCallback((next: (history: Route[]) => Route[]) => {
    setHistory(next);
    setLyricsOpen(false);
    main.current?.scrollTo(0, 0);
  }, []);
  const navigation = useMemo<Navigation>(
    () => ({
      open: (to) => go((h) => [...h, to]),
      replace: (to) => setHistory((h) => [...h.slice(0, -1), to]),
      forget: (id) =>
        go((h) => {
          const kept = h.filter((r) => !(r.name === "playlist" && r.id === id));
          return kept.length > 0 ? kept : [{ name: "library" }];
        }),
    }),
    [go],
  );
  const navigate = navigation.open;

  /** Kept here so that the search survives a visit to an artist or an album. */
  const [query, setQuery] = useState("");
  const [searchFocus, setSearchFocus] = useState<FocusRequest>({ selectAll: false });
  const openSearch = useCallback((selectAll: boolean) => {
    setHistory((h) => (h.at(-1)?.name === "search" ? h : [...h, { name: "search" }]));
    setSearchFocus({ selectAll });
    setLyricsOpen(false);
    main.current?.scrollTo(0, 0);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      if (showWelcome) document.getElementById("welcome-search")?.focus();
      else openSearch(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSearch, showWelcome]);

  const play = (tracks: readonly Track[], start: number) => player.play(tracks, start);

  const screen = () => {
    switch (route.name) {
      case "home":
        return (
          <HomeScreen
            player={player}
            nowPlaying={nowPlaying}
            onPlay={play}
            onNavigate={navigate}
            onOpenSearch={() => openSearch(false)}
          />
        );
      case "search":
        return (
          <SearchScreen
            query={query}
            onQuery={setQuery}
            focus={searchFocus}
            nowPlaying={nowPlaying}
            dispatch={player.dispatch}
            onPlay={play}
            onNavigate={navigate}
            notify={notify}
          />
        );
      case "artist":
        return (
          <ArtistScreen
            key={route.id}
            id={route.id}
            player={player}
            nowPlaying={nowPlaying}
            onPlay={play}
            onNavigate={navigate}
          />
        );
      case "album":
        return (
          <AlbumScreen
            key={route.id}
            id={route.id}
            player={player}
            nowPlaying={nowPlaying}
            onPlay={play}
          />
        );
      case "mix":
        return (
          <MixScreen key={route.mix.id} mix={route.mix} player={player} nowPlaying={nowPlaying} />
        );
      case "year":
        return (
          <YearScreen
            year={route.year}
            player={player}
            nowPlaying={nowPlaying}
            onNavigate={navigate}
            onYear={(year) => navigation.replace({ name: "year", year })}
          />
        );
      case "taste":
        return <TasteScreen notify={notify} onDone={() => go((h) => h.slice(0, -1))} />;
      case "settings":
        return <SettingsScreen section={route.section} player={player} />;
      case "library":
        return <LibraryScreen player={player} notify={notify} />;
      case "liked":
        return <LikedScreen player={player} nowPlaying={nowPlaying} />;
      case "downloaded":
        return <DownloadedScreen player={player} nowPlaying={nowPlaying} />;
      case "local":
        return <LocalFilesScreen player={player} nowPlaying={nowPlaying} />;
      case "playlist":
        return (
          <PlaylistScreen
            key={route.id}
            id={route.id}
            fresh={route.fresh === true}
            player={player}
            nowPlaying={nowPlaying}
          />
        );
    }
  };

  if (taste.isPending) return null;
  if (taste.data === null)
    return (
      <>
        <FirstTaste notify={notify} />
        <Toast message={toast} onDismiss={dismissToast} />
      </>
    );

  if (showWelcome)
    return (
      <>
        <Welcome
          onPlay={play}
          onType={(text) => {
            setTyped(true);
            setQuery(text);
            go(() => [{ name: "search" }]);
            setSearchFocus({ selectAll: false });
          }}
        />
        <Toast message={toast} onDismiss={dismissToast} />
      </>
    );

  return (
    <LibraryProvider notify={notify}>
      <DownloadsProvider notify={notify}>
        <NavigationContext.Provider value={navigation}>
          <RadioContext.Provider value={player.startRadio}>
            <div className={showNowPlaying ? "shell np-open" : "shell"}>
              <div className="np-stage">
                <div className="shell-body" inert={showNowPlaying}>
                  <Sidebar route={route} onNavigate={(to) => go(() => [to])} />
                  <main ref={main} className="main panel scroll">
                    {history.length > 1 && (
                      <button
                        type="button"
                        className="back-btn"
                        onClick={() => go((h) => h.slice(0, -1))}
                      >
                        <BackIcon />
                        Back
                      </button>
                    )}
                    {screen()}
                  </main>
                  {queueOpen && <QueuePanel player={player} onClose={() => setQueueOpen(false)} />}
                </div>
                {showNowPlaying && <NowPlaying player={player} onClose={closeNowPlaying} />}
              </div>
              {!showNowPlaying && (
                <PhoneDock
                  player={player}
                  route={route}
                  onNavigate={(to) => go(() => [to])}
                  onOpenNowPlaying={() => setLyricsOpen(true)}
                />
              )}
              <PlayerBar
                player={player}
                queueOpen={queueOpen}
                onToggleQueue={() => setQueueOpen((open) => !open)}
                lyricsOpen={showNowPlaying}
                onToggleLyrics={() => setLyricsOpen((open) => !open)}
                mini={mini.control}
              />
              <Toast message={toast} onDismiss={dismissToast} />
              {inDesktopApp && <MiniBroadcast player={player} />}
              {mini.pip && <MiniPip player={player} target={mini.pip} />}
            </div>
          </RadioContext.Provider>
        </NavigationContext.Provider>
      </DownloadsProvider>
    </LibraryProvider>
  );
}
