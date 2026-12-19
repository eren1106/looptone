// Build what the app ships, then run the Tauri CLI.
//
// Desktop: `bun run scripts/tauri.ts dev|build`. The server exe and the UI build are rebuilt every
// time. yt-dlp and deno are optional: placed in src-tauri/binaries/ (see README.md) they ship next
// to the app; without them the server uses the ones on the PATH.
//
// Android: `bun run scripts/tauri.ts android [tauri android build args]`. Builds the server for
// Node and the UI, fetches nodejs-mobile, puts them where the plugin's Android library takes them
// from (plugin/android/prebuilt), makes src-tauri/gen/android and builds an APK for arm64 phones.
// Needs the Android SDK, NDK and a JDK (README.md).
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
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

  const config = JSON.stringify({ bundle: { externalBin } });
  run(["bun", tauri, mode, "--config", config, ...tauriArgs], appDir);
}

/**
 * nodejs-mobile, Node for phones. The official project stopped at Node 18; this fork builds Node
 * 22, which the server needs (node:sqlite, music-metadata). Pinned to one release and checked
 * against its checksum: never whatever is newest.
 */
const NODEJS_MOBILE = {
  url: "https://github.com/RockinChaos/nodejs-mobile/releases/download/v22.24.0/nodejs-mobile-v22.24.0-android.zip",
  sha256: "135a73618a6ed1eb27d96aa5973796870e9755f5d2bb07e54f4c6f837a7b643f",
};

function buildAndroid(): void {
  // On Windows the NDK runs its linker through .cmd wrappers, which break on a path with a space
  // in it, and Rust links in its output folder. So that folder moves out of a project path with a
  // space in it.
  if (process.platform === "win32" && root.includes(" "))
    process.env.CARGO_TARGET_DIR ??= join(homedir(), ".cache", "looptone", "android-target");
  const prebuilt = join(appDir, "plugin/android/prebuilt");

  // The server and the UI, as assets that NodeService.kt unpacks on the phone.
  run(["bun", "run", "--filter", "@looptone/server", "build:node"]);
  run(["bun", "run", "--filter", "@looptone/ui", "build"]);
  const assets = join(prebuilt, "assets/looptone");
  rmSync(assets, { recursive: true, force: true });
  mkdirSync(assets, { recursive: true });
  copyFileSync(join(root, "apps/server/dist/node/server.mjs"), join(assets, "server.mjs"));
  cpSync(join(root, "apps/ui/dist"), join(assets, "ui"), { recursive: true });

  fetchNodejsMobile(prebuilt);

  // The desktop app's sidecar and resources are no use on a phone, and Tauri would look for them.
  const config = JSON.stringify({ bundle: { externalBin: [], resources: [] } });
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

/** Download nodejs-mobile once, check it, and unpack it into `prebuilt/libnode`. */
function fetchNodejsMobile(prebuilt: string): void {
  const dir = join(prebuilt, "libnode");
  if (existsSync(join(dir, "bin/arm64-v8a/libnode.so"))) return;
  const zip = join(prebuilt, "nodejs-mobile.zip");
  if (!existsSync(zip) || sha256(zip) !== NODEJS_MOBILE.sha256) {
    console.log(`Downloading ${NODEJS_MOBILE.url}`);
    run(["curl", "-fL", "--retry", "3", "-o", zip, NODEJS_MOBILE.url]);
  }
  const got = sha256(zip);
  if (got !== NODEJS_MOBILE.sha256) {
    rmSync(zip);
    throw new Error(`nodejs-mobile has checksum ${got}, not the pinned ${NODEJS_MOBILE.sha256}`);
  }
  const unpacked = join(prebuilt, "nodejs-mobile");
  rmSync(unpacked, { recursive: true, force: true });
  mkdirSync(unpacked, { recursive: true });
  // Windows' own tar reads zips; Git Bash's tar, first on its PATH, takes "C:" for a remote host.
  const windowsTar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  if (process.platform === "win32") run([windowsTar, "-xf", zip, "-C", unpacked]);
  else run(["unzip", "-q", zip, "-d", unpacked]);
  // The release may wrap everything in one folder: find the one that holds bin/ and include/.
  const home = findDir(
    unpacked,
    (d) => existsSync(join(d, "bin")) && existsSync(join(d, "include")),
  );
  if (!home) throw new Error(`no bin/ and include/ in ${zip}: ${readdirSync(unpacked).join(", ")}`);
  rmSync(dir, { recursive: true, force: true });
  renameSync(home, dir);
  rmSync(unpacked, { recursive: true, force: true });
  if (!existsSync(join(dir, "bin/arm64-v8a/libnode.so")))
    throw new Error(
      `no bin/arm64-v8a/libnode.so in ${zip}: ${readdirSync(join(dir, "bin")).join(", ")}`,
    );
}

function sha256(path: string): string {
  return new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");
}

function findDir(dir: string, ok: (dir: string) => boolean): string | null {
  if (ok(dir)) return dir;
  for (const name of readdirSync(dir)) {
    const child = join(dir, name);
    if (!statSync(child).isDirectory()) continue;
    const found = findDir(child, ok);
    if (found) return found;
  }
  return null;
}

// Last, once every constant above is set.
if (mode === "android") buildAndroid();
else buildDesktop(mode);
