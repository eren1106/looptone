# Looptone apps

One Tauri 2 project builds the Windows, Mac and Android apps. The server is a part of the app:
`server/`, a Rust library that the app runs in its own process on `127.0.0.1:4517`, then loads the
UI from. The page and `/stream` share one origin, so Web Audio works (Phase 0, spike 2). Quitting
the app stops the server. On Windows a job object also stops any yt-dlp it started, even if the app
crashes.

`server/` has the same API and the same library file as `apps/server`, the Bun server for the
browser. It also runs on its own, with the same environment variables:

```sh
LOOPTONE_PORT=4518 LOOPTONE_DATA_DIR=<temp folder> cargo run --release   # in server/
```

## Run and build

From the repository root:

```sh
bun desktop:dev     # debug build, then opens the app
bun desktop:build   # release build and the NSIS installer
```

Both build the UI, then run the Tauri CLI. Extra
arguments go to the CLI, for example `bun desktop:build --no-bundle` or
`bun desktop:build --debug`.

- The app: `src-tauri/target/release/looptone.exe` (`debug/` for dev builds),
  with the `ui/` folder next to it.
- The installer: `src-tauri/target/release/bundle/nsis/`. The first bundled
  build downloads NSIS into Tauri's cache.

A Mac build needs a Mac. Pushing a tag like `v0.2.0` makes GitHub Actions
(`.github/workflows/release.yml`) build the Windows installer and an Apple
Silicon `.dmg`, both with yt-dlp and deno inside, and attach them to a draft
release. "Run workflow" on the Actions tab builds the same files without a
release, as downloads on the run's page. The Mac app is ad-hoc signed, not notarized, so macOS asks once
before it opens (System Settings → Privacy & Security → Open Anyway).

For UI work, `bun run --filter @looptone/ui dev` in a browser is faster: the
desktop app shows the UI build, not Vite.

## Releasing

The version is `"version"` in `src-tauri/tauri.conf.json`. It is the one version of
every app (the installer, the Mac app, the APK, and the server's `/api/about`), and nothing
raises it but you.

1. Raise `"version"`, for example to `0.2.0`, and commit it.
2. Push a tag with the same number: `git tag v0.2.0` then `git push origin v0.2.0`. The
   release workflow builds from the tag and doesn't check that it matches the file.
3. Publish the draft release on GitHub once its files look right.

Android won't install an APK over one with a higher version, so a release never goes back
down. The same version again is fine.

## yt-dlp and deno

The server needs yt-dlp, and yt-dlp needs deno for YouTube. Without bundled
copies the app uses the ones on the PATH. To ship them inside the app, put
them in `src-tauri/binaries/` with the target triple in the name (`rustc
--print host-tuple` prints it):

```
src-tauri/binaries/yt-dlp-x86_64-pc-windows-msvc.exe   # yt-dlp.exe from github.com/yt-dlp/yt-dlp/releases
src-tauri/binaries/deno-x86_64-pc-windows-msvc.exe     # deno.exe from github.com/denoland/deno/releases
```

Then build again. The build script adds each one it finds to
`bundle.externalBin`, and the app's server runs the bundled yt-dlp, with the
app's folder first on its PATH so yt-dlp finds deno. The folder is ignored by git.

## Android

`bun android:build` builds an APK for arm64 phones (`bun android:build --debug` for a debug
build). It needs the Android SDK, the NDK (`NDK_HOME`) and a JDK. The APK is
`Looptone-<version>.apk` (`-debug`, or `-unsigned` without a signing key), in
`src-tauri/gen/android/app/build/outputs/apk/universal/`, under `release` or `debug`.

- `plugin/`: the Android half of the app, as a Tauri plugin, which Tauri adds to the build by
  itself. Its Kotlin (`plugin/android`) unpacks the UI, unpacks and updates yt-dlp
  (youtubedl-android) while the server already runs, and keeps playing with the screen off.
- The log of the server and of yt-dlp's updates: `adb logcat -s RustStdoutStderr System.err`.
- `src-tauri/gen/android`: Tauri's Android project. The build script makes it on each machine,
  since it holds that machine's paths, so it is not in git.
- Icon: `src-tauri/icons/android`, made from `src-tauri/icons/android-source` with
  `bun x tauri icon src-tauri/icons/android-source/icon.json -o <temp folder>`, copying its
  `android` folder over. The build script puts it into Tauri's Android project.
- Signing: Gradle's `android.injected.signing.*` properties name the key, as
  `.github/workflows/android.yml` does. Without them the APK is unsigned (release) or signed with
  a debug key.

## Details

- Port: 4517 every launch, because the UI keeps its settings in
  localStorage, which belongs to one origin. If the port is taken the window
  says so. `LOOPTONE_PORT` overrides it.
- Data: the server's default folder, `%APPDATA%\Looptone`, the same one
  `bun run start` uses.
- Server log: `%LOCALAPPDATA%\app.looptone.desktop\logs\server.log`.
- Mini player: the UI calls
  `window.__TAURI_INTERNALS__.invoke("open_mini_player")`. It opens, or
  focuses, a 360×120 always-on-top window at `/mini`. The server URL is a
  remote URL to Tauri, so `capabilities/default.json` grants the command to
  `http://127.0.0.1:*`.
- Windows: `dragDropEnabled: false` on every window, or Tauri takes over drag
  and drop and the playlist can't be reordered.
- Closing the main window quits the app, the mini player included.
