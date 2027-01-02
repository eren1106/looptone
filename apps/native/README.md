# Looptone apps

One Tauri 2 project builds the Windows, Mac, Android and iPhone apps. The server is a part of the app:
`server/`, a Rust library that the app runs in its own process on `127.0.0.1:4517`, then loads the
UI from. The page and `/stream` share one origin, so Web Audio works (Phase 0, spike 2). Quitting
the app stops the server. On Windows a job object also stops any yt-dlp it started, even if the app
crashes.

`server/` also runs on its own, for the browser version. The
[main README](../../README.md#settings) lists its environment variables:

```sh
LOOPTONE_PORT=4518 LOOPTONE_DATA_DIR=<temp folder> cargo run --release   # in server/
```

## Run and build

From the repository root:

```sh
pnpm desktop:dev     # debug build, then opens the app
pnpm desktop:build   # release build and the NSIS installer
```

Both build the UI, then run the Tauri CLI. Extra
arguments go to the CLI, for example `pnpm desktop:build --no-bundle` or
`pnpm desktop:build --debug`.

- The app: `src-tauri/target/release/looptone.exe` (`debug/` for dev builds),
  with the `ui/` folder next to it.
- The installer: `src-tauri/target/release/bundle/nsis/`. The first bundled
  build downloads NSIS into Tauri's cache.

A Mac build needs a Mac. Pushing a tag like `v0.2.0` makes GitHub Actions
(`.github/workflows/release.yml`) build the Windows installer, an Apple
Silicon `.dmg`, the APK and the IPA, and attach them to a draft release. "Run workflow" on the Actions tab builds the same files without a
release, as downloads on the run's page. The Mac app is ad-hoc signed, not notarized, so macOS asks once
before it opens (System Settings → Privacy & Security → Open Anyway).

For UI work, `pnpm dev` in a browser is faster: the
desktop app shows the UI build, not Vite.

## Releasing

The version is `"version"` in `src-tauri/tauri.conf.json`. It is the one version of
every app (the installer, the Mac app, the APK, and the server's `/api/about`), and nothing
raises it but you.

1. Raise `"version"`, for example to `0.2.0`, and commit it.
2. Push a tag with the same number: `git tag v0.2.0` then `git push origin v0.2.0`. The
   release workflow builds from the tag and doesn't check that it matches the file.
3. Publish the draft release on GitHub once its files look right. From then on installed desktop
   apps update to it.

Android won't install an APK over one with a higher version, so a release never goes back
down. The same version again is fine.

## How the desktop app updates itself

The app reads `latest.json` of the newest published release 30 seconds after it starts and every 12
hours (`src-tauri/src/updates.rs`, with Tauri's updater). It downloads a newer app while the music
plays and installs it when the owner closes Looptone, or at once from Settings › About.

An app only installs a file signed with the key whose public half is in `tauri.conf.json`
(`plugins.updater.pubkey`). The private half is the repository secret `TAURI_SIGNING_PRIVATE_KEY`.
Without that secret a release still has its installers, but no `latest.json`, so installed apps stay
as they are.

**Keep a copy of the private key.** Apps that are already installed trust no other, so if it is
lost, everybody has to install the next version by hand. A new pair:
`pnpm tauri signer generate -w <file>`, run in this folder.

The Android app doesn't update itself.

## yt-dlp and deno

The server needs yt-dlp as its backup, and yt-dlp needs deno for YouTube. The desktop app doesn't
bring them. It downloads both from GitHub 20 seconds after its first start, or as soon as a song
needs them, and checks each file against the fingerprint GitHub gives (`server/src/toolbox.rs`).

- They live in `tools/` in the data folder, one folder for each version, about 140 MB.
- A newer yt-dlp is looked for at every start and every 12 hours, and used from the next song on.
  Deno is renewed every 180 days.
- `LOOPTONE_YTDLP` makes the app run that yt-dlp instead, and download nothing.

## Android

`pnpm android:build` builds an APK for arm64 phones (`pnpm android:build --debug` for a debug
build). It needs the Android SDK, the NDK (`NDK_HOME`) and a JDK. The APK is
`Looptone-<version>.apk` (`-debug`, or `-unsigned` without a signing key), in
`src-tauri/gen/android/app/build/outputs/apk/universal/`, under `release` or `debug`.

- `plugin/`: the Android half of the app, as a Tauri plugin, which Tauri adds to the build by
  itself. Its Kotlin (`plugin/android`) unpacks the UI, unpacks and updates yt-dlp
  (youtubedl-android) while the server already runs, and keeps playing with the screen off.
- Splash screen: `plugin/android/src/main/res` (`drawable/splash*.xml`, `values*/splash.xml`), held
  until the page has loaded by `Splash.kt`. Android 12 and newer draw the logo as an animation;
  older ones show it still.
- The log of the server and of yt-dlp's updates: `adb logcat -s RustStdoutStderr System.err`.
- `src-tauri/gen/android`: Tauri's Android project. The build script makes it on each machine,
  since it holds that machine's paths, so it is not in git.
- Icon: `src-tauri/icons/android`, made from `src-tauri/icons/android-source` with
  `pnpm tauri icon src-tauri/icons/android-source/icon.json -o <temp folder>`, copying its
  `android` folder over. The build script puts it into Tauri's Android project.
- Signing: Gradle's `android.injected.signing.*` properties name the key, as
  `.github/workflows/android.yml` does. Without them the APK is unsigned (release) or signed with
  a debug key.

## iPhone

For one's own iPhone, without the App Store. An iPhone only takes an app signed with an Apple ID.
Sideloadly signs a ready-made one, and is the quicker way on Windows and Mac. Xcode builds and signs
it from the code, on a Mac.

### With Sideloadly (Windows or Mac)

1. Download `Looptone.ipa` from the [newest release](https://github.com/eren1106/looptone/releases/latest).
2. Install [Sideloadly](https://sideloadly.io).
   - Windows: it also needs iTunes and iCloud, from the links on Sideloadly's page. The Microsoft
     Store versions don't work with it.
   - Mac: it may ask to control the Mail app. Allow it, or keep Mail open yourself.
3. Connect the iPhone over USB, drag the IPA into Sideloadly, enter an Apple ID and press Start.
4. Allow the app [on the iPhone](#on-the-iphone).

### With Xcode (Mac)

1. Install Xcode from the App Store and open it once. Then, besides Node, pnpm and Rust:
   `brew install cocoapods` and `rustup target add aarch64-apple-ios`.
2. In Xcode → Settings → Accounts, add an Apple ID. A free one works.
3. From the repository root, run `pnpm install`, then `pnpm ios:build --open`. It opens the project
   in Xcode. Leave the command running, because Xcode's build needs it.
4. Select the project, then the `looptone_iOS` target. Under Signing & Capabilities, pick the Apple
   ID as the Team. If Xcode says the bundle identifier isn't available, change it to one of your own.
5. In Product → Scheme → Edit Scheme → Run, set Build Configuration to `release`. The debug one is
   slower.
6. Connect the iPhone over USB, choose it at the top of the window and press Run.
7. Allow the app [on the iPhone](#on-the-iphone), and press Run again if Xcode had stopped.

### On the iPhone

Turn on Settings → Privacy & Security → Developer Mode, and trust the Apple ID under Settings →
General → VPN & Device Management.

With a free Apple ID the app stops opening after 7 days, until it is installed again. Installing over
the old one, the same way and with the same Apple ID, keeps the library.

### How it works

- `player/`: plays the songs with Apple's player, because iOS stops a page's sound when the screen
  locks. `engine.rs` holds the rules and `mixer.rs` plays karaoke; both run on any computer
  (`cargo test`). `ios.rs` is the player, the lock screen and calls. `cargo clippy --target aarch64-apple-ios` checks it without
  a Mac. The page's side is `apps/ui/src/player/iosOutput.ts`.
- Karaoke has the light model only, as on Android. The page takes the singer out and sends the music
  to the app, which mixes it. With the screen off the page sleeps, so the singer comes back where
  nothing is made yet. Finished songs are not kept.
- Not there: the equalizer, which needs the page's own sound, and yt-dlp, which iOS doesn't let an
  app run. A song that YouTube gives no direct link to doesn't play.
- `.github/workflows/ios.yml` builds the unsigned IPA on GitHub's Mac for each release, on every push
  to the `ios-app` branch, and from "Run workflow" on the Actions tab. `pnpm ios:build` does it on
  one's own Mac, into `src-tauri/gen/apple/build/`.
- `scripts/try-ios.ts` tries the app on a simulator, as that workflow does, except for a release.

## Details

- Port: 4517 every launch, because the UI keeps its settings in
  localStorage, which belongs to one origin. If the port is taken the window
  says so. `LOOPTONE_PORT` overrides it.
- Data: the server's default folder, `%APPDATA%\Looptone`, the same one
  the browser version uses.
- Server log: `%LOCALAPPDATA%\app.looptone.desktop\logs\server.log`.
- Mini player: the UI calls
  `window.__TAURI_INTERNALS__.invoke("open_mini_player")`. It opens, or
  focuses, a 360×120 always-on-top window at `/mini`. The server URL is a
  remote URL to Tauri, so `capabilities/default.json` grants the command to
  `http://127.0.0.1:*`.
- Windows: `dragDropEnabled: false` on every window, or Tauri takes over drag
  and drop and the playlist can't be reordered.
- Closing the main window quits the app, the mini player included.
