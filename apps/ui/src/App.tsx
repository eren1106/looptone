import { current, type Track } from "@looptone/core";
import { useRef, useState } from "react";
import { BackIcon } from "./components/Icons";
import { PlayerBar } from "./components/PlayerBar";
import { QueuePanel } from "./components/QueuePanel";
import { Sidebar } from "./components/Sidebar";
import { Toast, useToast } from "./components/Toast";
import { usePlayer } from "./player/usePlayer";
import type { Route } from "./route";
import { AlbumScreen } from "./screens/Album";
import { ArtistScreen } from "./screens/Artist";

const HOME: Route = { name: "home" };

export function App() {
  const [toast, notify] = useToast();
  const player = usePlayer(notify);
  const nowPlaying = current(player.state.queue)?.videoId ?? null;
  const [queueOpen, setQueueOpen] = useState(true);

  /** Screens the user opened, newest last. The sidebar starts a new history; Back pops one. */
  const [history, setHistory] = useState<Route[]>([HOME]);
  const route = history.at(-1) ?? HOME;
  const main = useRef<HTMLElement>(null);
  const go = (next: (history: Route[]) => Route[]) => {
    setHistory(next);
    main.current?.scrollTo(0, 0);
  };
  const navigate = (to: Route) => go((h) => [...h, to]);

  const play = (tracks: readonly Track[], start: number) =>
    player.dispatch({ type: "playNow", tracks, start });

  const screen = () => {
    switch (route.name) {
      case "home":
      case "search":
        return null;
      case "artist":
        return (
          <ArtistScreen
            key={route.id}
            id={route.id}
            nowPlaying={nowPlaying}
            onPlay={play}
            onNavigate={navigate}
          />
        );
      case "album":
        return <AlbumScreen key={route.id} id={route.id} nowPlaying={nowPlaying} onPlay={play} />;
    }
  };

  return (
    <div className="shell">
      <div className="shell-body">
        <Sidebar route={route} onNavigate={(to) => go(() => [to])} />
        <main ref={main} className="main panel scroll">
          {history.length > 1 && (
            <button type="button" className="back-btn" onClick={() => go((h) => h.slice(0, -1))}>
              <BackIcon />
              Back
            </button>
          )}
          {screen()}
        </main>
        {queueOpen && <QueuePanel player={player} onClose={() => setQueueOpen(false)} />}
      </div>
      <PlayerBar
        player={player}
        queueOpen={queueOpen}
        onToggleQueue={() => setQueueOpen((open) => !open)}
      />
      <Toast message={toast} />
    </div>
  );
}
