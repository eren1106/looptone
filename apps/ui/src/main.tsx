import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { followKeyboard } from "./keyboard";
import { MiniWindow } from "./mini/channel";
import { inIosApp, touchScreen } from "./platform";
import { queryClient } from "./queries";
import { followThemeChanges } from "./theme";
import "./styles.css";
import "./touch.css";

followThemeChanges();
if (touchScreen) followKeyboard();
// iOS would zoom in on every text field that is tapped, and stay there.
if (inIosApp)
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute("content", "width=device-width, maximum-scale=1, viewport-fit=cover");

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
// The desktop app opens the mini player as a second window at /mini. It plays no music itself.
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {location.pathname === "/mini" ? <MiniWindow /> : <App />}
    </QueryClientProvider>
  </StrictMode>,
);
