// Build what the desktop app ships, then run the Tauri CLI: `bun run scripts/tauri.ts dev|build`.
// The server exe and the UI build are rebuilt every time. yt-dlp and deno are optional: placed in
// src-tauri/binaries/ (see README.md) they ship next to the app; without them the server uses the
// ones on the PATH.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const [mode, ...tauriArgs] = process.argv.slice(2);
if (mode !== "dev" && mode !== "build") {
  console.error("usage: bun run scripts/tauri.ts dev|build [tauri args]");
  process.exit(1);
}

const desktopDir = join(import.meta.dir, "..");
const root = join(desktopDir, "../..");
const binaries = join(desktopDir, "src-tauri/binaries");
const exe = process.platform === "win32" ? ".exe" : "";

function run(cmd: string[], cwd = root): void {
  const { exitCode } = Bun.spawnSync(cmd, { cwd, stdio: ["inherit", "inherit", "inherit"] });
  if (exitCode !== 0) process.exit(exitCode);
}

// Tauri finds a sidecar by its name plus the target triple, e.g. deno-x86_64-pc-windows-msvc.exe.
const triple = Bun.spawnSync(["rustc", "--print", "host-tuple"]).stdout.toString().trim();
if (!triple) throw new Error("rustc --print host-tuple printed nothing; is Rust 1.84+ installed?");

run(["bun", "run", "--filter", "@looptone/server", "compile"]);
run(["bun", "run", "--filter", "@looptone/ui", "build"]);
mkdirSync(binaries, { recursive: true });
copyFileSync(
  join(root, "apps/server/dist", `looptone-server${exe}`),
  join(binaries, `looptone-server-${triple}${exe}`),
);

const externalBin: string[] = [];
for (const name of ["looptone-server", "yt-dlp", "deno"]) {
  if (existsSync(join(binaries, `${name}-${triple}${exe}`))) externalBin.push(`binaries/${name}`);
  else console.log(`${name}-${triple}${exe} is not in src-tauri/binaries: the app uses the PATH`);
}

// `bun x tauri` loses the quotes around arguments on Windows, so run the CLI's script directly.
const tauri = Bun.resolveSync("@tauri-apps/cli/tauri.js", desktopDir);
const config = JSON.stringify({ bundle: { externalBin } });
run(["bun", tauri, mode, "--config", config, ...tauriArgs], desktopDir);
