// Build what the app ships, then run the Tauri CLI.
//
// Desktop: `bun run scripts/tauri.ts dev|build`. The UI build is rebuilt every time. yt-dlp and deno
// are optional: placed in src-tauri/binaries/ (see README.md) they ship next to the app; without
// them the server uses the ones on the PATH.
//
// Android: `bun run scripts/tauri.ts android [tauri android build args]`. Builds the UI, puts it
// where the plugin's Android library takes it from (plugin/android/prebuilt), makes
// src-tauri/gen/android and builds an APK for arm64 phones. Needs the Android SDK, NDK and a JDK
// (README.md).
import {
  appendFileSync,
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const [mode, ...tauriArgs] = process.argv.slice(2);
if (mode !== "dev" && mode !== "build" && mode !== "android") {
  console.error("usage: bun run scripts/tauri.ts dev|build|android [tauri args]");
  process.exit(1);
}

const appDir = join(import.meta.dir, "..");
const root = join(appDir, "../..");
const binaries = join(appDir, "src-tauri/binaries");
const exe = process.platform === "win32" ? ".exe" : "";
// `bun x tauri` loses the quotes around arguments on Windows, so run the CLI's script directly.
const tauri = Bun.resolveSync("@tauri-apps/cli/tauri.js", appDir);

function run(cmd: string[], cwd = root): void {
  // The environment as it is now, with what this script set (Bun's default is the one it started with).
  const { exitCode } = Bun.spawnSync(cmd, {
    cwd,
    env: process.env,
    stdio: ["inherit", "inherit", "inherit"],
  });
  if (exitCode !== 0) process.exit(exitCode);
}

function buildDesktop(mode: "dev" | "build"): void {
  // Tauri finds a sidecar by its name plus the target triple, e.g. deno-x86_64-pc-windows-msvc.exe.
  const triple = Bun.spawnSync(["rustc", "--print", "host-tuple"]).stdout.toString().trim();
  if (!triple)
    throw new Error("rustc --print host-tuple printed nothing; is Rust 1.84+ installed?");

  run(["bun", "run", "--filter", "@looptone/ui", "build"]);

  const externalBin: string[] = [];
  for (const name of ["yt-dlp", "deno"]) {
    if (existsSync(join(binaries, `${name}-${triple}${exe}`))) externalBin.push(`binaries/${name}`);
    else console.log(`${name}-${triple}${exe} is not in src-tauri/binaries: the app uses the PATH`);
  }

  const config = JSON.stringify({ bundle: { externalBin } });
  run(["bun", tauri, mode, "--config", config, ...tauriArgs], appDir);
}

function buildAndroid(): void {
  // On Windows the NDK runs its linker through .cmd wrappers, which break on a path with a space
  // in it, and Rust links in its output folder. So that folder moves out of a project path with a
  // space in it.
  if (process.platform === "win32" && root.includes(" "))
    process.env.CARGO_TARGET_DIR ??= join(homedir(), ".cache", "looptone", "android-target");

  // The UI, as assets that ServerPlugin.kt unpacks on the phone. Without karaoke's 28 MB engine:
  // phones have no karaoke (apps/ui/src/platform.ts).
  run(["bun", "run", "--filter", "@looptone/ui", "build"]);
  const assets = join(appDir, "plugin/android/prebuilt/assets/looptone");
  rmSync(assets, { recursive: true, force: true });
  cpSync(join(root, "apps/ui/dist"), join(assets, "ui"), {
    recursive: true,
    filter: (path) => !path.endsWith(".wasm"),
  });

  // On a phone the UI ships as those assets, not as the desktop app's resource.
  const config = JSON.stringify({ bundle: { resources: [] } });
  // Tauri's Android project is made on each machine (it holds this machine's paths). Looptone's
  // Android code is a plugin Tauri adds by itself (plugin/), except one app setting a plugin can't
  // make: youtubedl-android runs Python and QuickJS as programs from the native library folder,
  // so the app's libraries must be unpacked on install.
  const gen = join(appDir, "src-tauri/gen/android");
  if (!existsSync(gen))
    run(
      ["bun", tauri, "android", "init", "--ci", "--skip-targets-install", "--config", config],
      appDir,
    );
  // Looptone's app icon (src-tauri/icons/android) in place of the Tauri icon init puts there.
  cpSync(join(appDir, "src-tauri/icons/android"), join(gen, "app/src/main/res"), {
    recursive: true,
  });
  const gradle = join(gen, "app/build.gradle.kts");
  if (!readFileSync(gradle, "utf8").includes("useLegacyPackaging"))
    appendFileSync(
      gradle,
      "\n// Added by Looptone's scripts/tauri.ts.\nandroid { packaging { jniLibs { useLegacyPackaging = true } } }\n",
    );

  run(
    [
      "bun",
      tauri,
      "android",
      "build",
      "--apk",
      "--target",
      "aarch64",
      "--ci",
      "--config",
      config,
      ...tauriArgs,
    ],
    appDir,
  );
  nameApk(
    join(
      gen,
      "app/build/outputs/apk/universal",
      tauriArgs.includes("--debug") ? "debug" : "release",
    ),
  );
}

/** Tauri names the APK app-universal-release.apk: call it Looptone-<version>.apk instead. */
function nameApk(dir: string): void {
  const { version } = JSON.parse(readFileSync(join(appDir, "src-tauri/tauri.conf.json"), "utf8"));
  for (const file of readdirSync(dir)) if (file.startsWith("Looptone-")) rmSync(join(dir, file));
  for (const file of readdirSync(dir)) {
    // Keeps "-unsigned" when a release build had no signing key.
    const name = file
      .replace(/^app-universal-release/, `Looptone-${version}`)
      .replace(/^app-universal-debug/, `Looptone-${version}-debug`);
    if (name === file || !file.endsWith(".apk")) continue;
    renameSync(join(dir, file), join(dir, name));
    console.log(`APK: ${join(dir, name)}`);
  }
}

if (mode === "android") buildAndroid();
else buildDesktop(mode);
