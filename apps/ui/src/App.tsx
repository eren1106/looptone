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
import { MiniPip, useMiniPlayer } from "./mini/useMiniPlayer";
import { inDesktopApp } from "./platform";
import { type CurrentSong, usePaused } from "./player/nowPlaying";
import { RadioContext } from "./player/radio";
import { usePlayer } from "./player/usePlayer";
import { queries } from "./queries";
import { type Navigation, NavigationContext, parseUrl, type Route, routeUrl } from "./route";
import { AlbumScreen } from "./screens/Album";
import { ArtistScreen } from "./screens/Artist";
import { DownloadedScreen } from "./screens/Downloaded";
import { HomeScreen } from "./screens/Home";
import { LibraryScreen } from "./screens/Library";
import { LikedScreen } from "./screens/Liked";
import { LocalFilesScreen } from "./screens/LocalFiles";
import { NowPlaying } from "./screens/NowPlaying";
import { PlaylistScreen } from "./screens/Playlist";
import { type FocusRequest, SearchScreen } from "./screens/Search";
import { SettingsScreen } from "./screens/Settings";
import { StatsScreen } from "./screens/Stats";
import { FirstTaste, TasteScreen } from "./screens/Taste";
import { Welcome } from "./screens/Welcome";
import { hasStarted, markStarted } from "./storage";

const HOME: Route = { name: "home" };

/** What the app keeps in each browser-history entry. */
type Entry = { depth: number };

const depthOf = (state: unknown): number => {
  const depth = (state as Partial<Entry> | null)?.depth;
  return typeof depth === "number" ? depth : 0;
};

/** The screen the address bar names; Home for a path that names none. */
const screenInUrl = () => parseUrl(location) ?? { route: HOME, query: "" };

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

  /**
   * The screen comes from the URL, and the browser's history is the app's: its Back and Forward
   * move between screens. Each entry remembers its depth, the screens opened since the sidebar
   * last started over, so the app's own Back shows only where it leads to one of them.
   */
  const [opened] = useState(screenInUrl);
  const [route, setRoute] = useState(opened.route);
  const [depth, setDepth] = useState(() => depthOf(window.history.state));
  /** Kept here so that the search survives a visit to an artist or an album. */
  const [query, setQuery] = useState(opened.query);
  const queryNow = useRef(query);
  queryNow.current = query;
  const main = useRef<HTMLElement>(null);

  const go = useCallback((to: Route, depth: number, query = queryNow.current) => {
    window.history.pushState({ depth } satisfies Entry, "", routeUrl(to, query));
    setRoute(to);
    setDepth(depth);
    setLyricsOpen(false);
    main.current?.scrollTo(0, 0);
  }, []);
  const back = useCallback(() => window.history.back(), []);
  /** Start a new history from the sidebar or the phone dock: the app's Back hides. */
  const startOver = useCallback((to: Route) => go(to, 0), [go]);
  const navigation = useMemo<Navigation>(
    () => ({
      open: (to) => go(to, depthOf(window.history.state) + 1),
      replace: (to) => {
        window.history.replaceState(window.history.state, "", routeUrl(to, queryNow.current));
        setRoute(to);
      },
      forget: (id) => {
        if (location.pathname !== routeUrl({ name: "playlist", id })) return;
        if (depthOf(window.history.state) > 0) back();
        else startOver({ name: "library" });
      },
    }),
    [go, back, startOver],
  );
  const navigate = navigation.open;

  useEffect(() => {
    // A path that names no screen shows Home, so its URL says so too.
    window.history.replaceState(window.history.state, "", routeUrl(opened.route, opened.query));
    const onPop = (e: PopStateEvent) => {
      const shown = screenInUrl();
      setRoute(shown.route);
      setDepth(depthOf(e.state));
      if (shown.route.name === "search") setQuery(shown.query);
      setLyricsOpen(false);
      main.current?.scrollTo(0, 0);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [opened]);

  // Typing in Search keeps its URL up to date, without an entry per key.
  useEffect(() => {
    if (route.name !== "search") return;
    const url = routeUrl(route, query);
    if (url !== location.pathname + location.search)
      window.history.replaceState(window.history.state, "", url);
  }, [route, query]);

  const [searchFocus, setSearchFocus] = useState<FocusRequest>({ selectAll: false });
  const openSearch = useCallback(
    (selectAll: boolean) => {
      if (location.pathname !== "/search")
        go({ name: "search" }, depthOf(window.history.state) + 1);
      else {
        setLyricsOpen(false);
        main.current?.scrollTo(0, 0);
      }
      setSearchFocus({ selectAll });
    },
    [go],
  );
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
      case "stats":
        return (
          <StatsScreen
            range={route.range}
            player={player}
            nowPlaying={nowPlaying}
            onNavigate={navigate}
          />
        );
      case "taste":
        return (
          <TasteScreen notify={notify} onDone={() => (depth > 0 ? back() : startOver(HOME))} />
        );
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
            go({ name: "search" }, 0, text);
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
                  <Sidebar route={route} onNavigate={startOver} />
                  <main ref={main} className="main panel scroll">
                    {depth > 0 && (
                      <button type="button" className="back-btn" onClick={back}>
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
                  onNavigate={startOver}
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
