import { current, type Track } from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { arrive, entryOf, leaveScreen, newKey, openScreen, useLayer } from "./back";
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
import { inDesktopApp, inIosApp } from "./platform";
import { endAndroidSplash } from "./player/androidMedia";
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
import { isSheet, slides } from "./screens/sheet";
import { FirstTaste, TasteScreen } from "./screens/Taste";
import { setCovered } from "./theme";

const HOME: Route = { name: "home" };

/** The screen the address bar names; Home for a path that names none. */
const screenInUrl = () => parseUrl(location) ?? { route: HOME, query: "" };

/** How long a screen that is still loading has to grow as long as it was. */
const GROW_MS = 2000;

/** Scroll to where the screen was left. Returns the function that gives up on it. */
function scrollBack(screen: HTMLElement, top: number): () => void {
  const since = performance.now();
  let frame = 0;
  const giveUp = () => cancelAnimationFrame(frame);
  const look = () => {
    screen.scrollTo(0, top);
    if (screen.scrollTop < top - 1 && performance.now() - since < GROW_MS)
      frame = requestAnimationFrame(look);
  };
  look();
  // The user scrolls by hand meanwhile.
  if (frame)
    for (const by of ["touchstart", "wheel", "keydown"])
      screen.addEventListener(by, giveUp, { once: true, passive: true });
  return giveUp;
}

export function App() {
  const [toast, notify, dismissToast] = useToast();
  // Null until the owner saved or skipped the first-launch picks. If the server is down, the app
  // goes on without asking: its screens say what is wrong.
  const taste = useQuery(queries.taste());
  // Nothing shows until that is known: the Android app keeps its splash screen for as long.
  const shown = !taste.isPending;
  useEffect(() => {
    if (shown) endAndroidSplash();
  }, [shown]);
  const player = usePlayer(notify);
  const mini = useMiniPlayer(notify);
  const playingId = current(player.state.queue)?.id ?? null;
  const paused = usePaused(player.audio);
  const nowPlaying = useMemo<CurrentSong | null>(
    () => (playingId ? { id: playingId, paused } : null),
    [playingId, paused],
  );
  const [queueOpen, setQueueOpen] = useState(true);
  /**
   * Now Playing covers the screens until it is closed or the user goes to another screen. On a phone it
   * slides up when it opens, unless it is "there" at once, and shows for a moment more as it closes.
   */
  const [sheet, setSheet] = useState<"open" | "there" | "closing" | null>(null);
  const showNowPlaying = sheet !== null && playingId !== null;
  const closeNowPlaying = useCallback(() => setSheet(slides() ? "closing" : null), []);
  const covers = showNowPlaying && sheet !== "closing";
  useLayer(
    "now-playing",
    covers,
    // An iPhone slides it away itself, along with the swipe, and back again on a swipe forward.
    () => (inIosApp ? setSheet(null) : closeNowPlaying()),
    () => setSheet(playingId === null ? null : inIosApp ? "there" : "open"),
  );
  useEffect(() => setCovered(covers && isSheet()), [covers]);
  // The last song left the queue. The next one must not open Now Playing by itself.
  useEffect(() => {
    if (playingId === null) setSheet(null);
  }, [playingId]);

  /**
   * The screen comes from the URL, and the browser's history is the app's: its Back and Forward
   * move between screens (back.ts). The app's own Back shows only where it leads to one of them.
   */
  const [opened] = useState(() => ({
    ...screenInUrl(),
    entry: { ...entryOf(window.history.state), key: newKey(), layers: [] },
  }));
  const [route, setRoute] = useState(opened.route);
  const [depth, setDepth] = useState(opened.entry.depth);
  /** The history entry of the screen that shows. */
  const [shownKey, setShownKey] = useState(opened.entry.key);
  const keyNow = useRef(shownKey);
  /** How far down each screen in the history was left. */
  const [leftAt] = useState(() => new Map<string, number>());
  /** Kept here so that the search survives a visit to an artist or an album. */
  const [query, setQuery] = useState(opened.query);
  const queryNow = useRef(query);
  queryNow.current = query;
  const main = useRef<HTMLElement>(null);

  const show = useCallback(
    (to: Route, { depth, key }: { depth: number; key: string }) => {
      if (main.current) leftAt.set(keyNow.current, main.current.scrollTop);
      keyNow.current = key;
      setShownKey(key);
      setRoute(to);
      setDepth(depth);
      setSheet(null);
      setSearchFocus(null);
    },
    [leftAt],
  );
  // A new screen starts at its top. One that Back returns to is as far down as it was.
  useLayoutEffect(
    () => (main.current ? scrollBack(main.current, leftAt.get(shownKey) ?? 0) : undefined),
    [shownKey, leftAt],
  );

  const [searchFocus, setSearchFocus] = useState<FocusRequest | null>(null);
  const go = useCallback(
    (to: Route, depth: number) =>
      openScreen(depth, routeUrl(to, queryNow.current), (entry) => show(to, entry)),
    [show],
  );
  const toTop = useCallback(() => {
    setSheet(null);
    main.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, []);
  /**
   * Start a new history from the sidebar or the phone dock: the app's Back hides. On the screen that
   * shows already, go to its top, as a phone's tabs do.
   */
  const startOver = useCallback(
    (to: Route) => {
      if (routeUrl(to, queryNow.current) !== location.pathname + location.search) go(to, 0);
      else {
        toTop();
        if (to.name === "search") setSearchFocus({ selectAll: false });
      }
    },
    [go, toTop],
  );
  const navigation = useMemo<Navigation>(
    () => ({
      open: (to) => go(to, entryOf(window.history.state).depth + 1),
      replace: (to) => {
        window.history.replaceState(window.history.state, "", routeUrl(to, queryNow.current));
        setRoute(to);
      },
      forget: (id) => {
        if (location.pathname !== routeUrl({ name: "playlist", id })) return;
        if (entryOf(window.history.state).depth > 0) leaveScreen();
        else startOver({ name: "library" });
      },
    }),
    [go, startOver],
  );
  const navigate = navigation.open;

  useEffect(() => {
    // A path that names no screen shows Home, so its URL says so too.
    window.history.replaceState(opened.entry, "", routeUrl(opened.route, opened.query));
    const onPop = () => {
      const entry = arrive();
      if (entry.key === keyNow.current) return; // Only a layer over this screen closed.
      const shown = screenInUrl();
      if (shown.route.name === "search") setQuery(shown.query);
      show(shown.route, entry);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [opened, show]);

  // Typing in Search keeps its URL up to date, without an entry per key.
  useEffect(() => {
    if (route.name !== "search") return;
    const url = routeUrl(route, query);
    if (url !== location.pathname + location.search)
      window.history.replaceState(window.history.state, "", url);
  }, [route, query]);

  const openSearch = useCallback(
    (selectAll: boolean) => {
      if (location.pathname !== "/search")
        go({ name: "search" }, entryOf(window.history.state).depth + 1);
      else toTop();
      setSearchFocus({ selectAll });
    },
    [go, toTop],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      openSearch(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSearch]);

  /** Show a YouTube playlist as if its link was pasted into Search, ready to import. */
  const openYoutubePlaylist = (listId: string) => {
    const link = `https://www.youtube.com/playlist?list=${listId}`;
    setQuery(link);
    queryNow.current = link; // For the URL, which is made before the next render.
    navigate({ name: "search" });
  };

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
            player={player}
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
            onOpenPlaylist={openYoutubePlaylist}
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
          <TasteScreen
            notify={notify}
            onDone={() => (depth > 0 ? leaveScreen() : startOver(HOME))}
          />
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
        return <LocalFilesScreen player={player} nowPlaying={nowPlaying} notify={notify} />;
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

  if (!shown) return null;
  if (taste.data === null)
    return (
      <>
        <FirstTaste notify={notify} />
        <Toast message={toast} onDismiss={dismissToast} />
      </>
    );

  return (
    <LibraryProvider notify={notify}>
      <DownloadsProvider notify={notify}>
        <NavigationContext.Provider value={navigation}>
          <RadioContext.Provider value={player.startRadio}>
            <div
              className={showNowPlaying ? "shell np-open" : "shell"}
              data-sheet={sheet ?? undefined}
              onAnimationEnd={(e) => {
                if (e.animationName !== "np-down") return;
                e.currentTarget.style.removeProperty("--np-down");
                setSheet(null);
              }}
            >
              <div className="np-stage">
                <div className="shell-body" inert={showNowPlaying}>
                  <Sidebar route={route} onNavigate={startOver} />
                  <main ref={main} className="main panel scroll">
                    {depth > 0 && (
                      <button type="button" className="back-btn" onClick={leaveScreen}>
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
              <PhoneDock
                player={player}
                route={route}
                covered={showNowPlaying}
                onNavigate={startOver}
                onOpenNowPlaying={() => setSheet("open")}
              />
              <PlayerBar
                player={player}
                queueOpen={queueOpen}
                onToggleQueue={() => setQueueOpen((open) => !open)}
                lyricsOpen={showNowPlaying}
                onToggleLyrics={() => (showNowPlaying ? closeNowPlaying() : setSheet("open"))}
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
