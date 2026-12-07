import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { MiniWindow } from "./mini/channel";
import { queryClient } from "./queries";
import { followThemeChanges } from "./theme";
import "./styles.css";

followThemeChanges();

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
