import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { MiniWindow } from "./mini/channel";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
// The desktop app opens the mini player as a second window at /mini. It plays no music itself.
createRoot(root).render(
  <StrictMode>{location.pathname === "/mini" ? <MiniWindow /> : <App />}</StrictMode>,
);
