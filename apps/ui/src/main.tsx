import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { MiniWindow } from "./mini/channel";
import { deviceName, onThisComputer, phoneSized } from "./remote/device";
import { RemoteApp } from "./remote/RemoteApp";
import "./styles.css";

/**
 * A phone on the home network drives the computer's player. It plays here only when the owner
 * asks, and turns back into a remote when the computer takes over again.
 */
function Phone() {
  const [here, setHere] = useState(false);
  if (!here) return <RemoteApp onPlayHere={() => setHere(true)} />;
  return <App link={{ name: deviceName(), onReplaced: () => setHere(false) }} />;
}

function page() {
  // The desktop app opens the mini player as a second window at /mini. It plays no music itself.
  if (location.pathname === "/mini") return <MiniWindow />;
  if (onThisComputer) return <App link={{ name: deviceName() }} />;
  return phoneSized ? <Phone /> : <App link={null} />;
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
createRoot(root).render(<StrictMode>{page()}</StrictMode>);
