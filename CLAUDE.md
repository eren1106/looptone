# Looptone

Self-hosted music player. Bun workspace: `packages/core` (pure logic), `apps/server` (Bun, Hono,
bun:sqlite), `apps/ui` (React, Vite), `apps/native` (Tauri around the server: the Windows, Mac and Android apps).

## Commands
- `bun dev`: the server (restarts on save) and Vite together, on ports 4517 and 5173.
- `bun lint` (Biome; `bun format` fixes), `bun typecheck`, `bun run test`.
- One test file: `bun test apps/server/src/tools.test.ts`.
- `bun run --cwd apps/ui build`: the server serves `apps/ui/dist`, so rebuild before checking a
  UI change through the server.
- `bun desktop:build`: the Windows installer.
- `bun run --cwd apps/site dev`: the landing site (Astro, port 4321). It renders the app's own
  components and `styles.css` from `@looptone/ui` to static HTML.

## Running it safely
- The owner's own server runs on port 4517 with their real library (`%APPDATA%\Looptone`), and
  Vite (`bun run --cwd apps/ui dev`, port 5173) talks to it. Never stop either or test against them.
- Test server: `LOOPTONE_PORT=4518 LOOPTONE_DATA_DIR=<temp dir> bun run --cwd apps/server start`.
- In browser checks, stop songs playing aloud:
  `HTMLMediaElement.prototype.play = () => Promise.resolve()`.

## Where songs come from
- youtubei.js (`catalog.ts`) finds them: search, Home, charts, artist and album pages.
- `direct.ts` asks YouTube for a song's audio link. yt-dlp is the backup: it finds the link when
  YouTube gives none, and searches when youtubei.js fails. It also downloads. It must be on the
  PATH, or set `LOOPTONE_YTDLP`.
- Downloaded and local songs play from disk and never touch YouTube.

## Product rules
- Mock data only in designs, UI text and tests ("Mock Artist", "Mock Song").
