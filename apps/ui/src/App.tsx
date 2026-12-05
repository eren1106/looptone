import { useState } from "react";
import { PlayerBar } from "./components/PlayerBar";
import { QueuePanel } from "./components/QueuePanel";
import { Sidebar } from "./components/Sidebar";
import { Toast, useToast } from "./components/Toast";
import { usePlayer } from "./player/usePlayer";
import type { Route } from "./route";

export function App() {
  const [toast, notify] = useToast();
  const player = usePlayer(notify);
  const [route, setRoute] = useState<Route>({ name: "home" });
  const [queueOpen, setQueueOpen] = useState(true);

  return (
    <div className="shell">
      <div className="shell-body">
        <Sidebar route={route} onNavigate={setRoute} />
        <main className="main panel scroll" />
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
