
// ---- Looptone: apps/desktop/android/app.gradle.kts, added by scripts/tauri.ts ----
// `tauri android init` makes src-tauri/gen/android anew on every build, so what Looptone adds to
// the Android app lives in apps/desktop/android/ and comes in from here.
val looptone = rootProject.file("../../../android")

android {
    // ServerPlugin, NodeService, PlaybackService and MediaBridge.
    sourceSets["main"].java.srcDir(looptone.resolve("src/main/java"))
    // The server's Node build and the UI build, which NodeService unpacks on first launch.
    sourceSets["main"].assets.srcDir(looptone.resolve("build/assets"))
    // nodejs-mobile's libnode.so, one folder per ABI.
    sourceSets["main"].jniLibs.srcDir(looptone.resolve("build/libnode/bin"))
    // PlaybackService and its permissions. The main manifest is Tauri's, so ours comes in through
    // the build types, whose manifests Android merges into it.
    for (type in listOf("debug", "release"))
        sourceSets[type].manifest.srcFile(looptone.resolve("src/main/AndroidManifest.xml"))

    // liblooptone_node.so, which starts Node.
    externalNativeBuild {
        cmake { path = looptone.resolve("src/main/cpp/CMakeLists.txt") }
    }
    defaultConfig {
        externalNativeBuild {
            cmake {
                arguments += "-DLIBNODE_DIR=${looptone.resolve("build/libnode").absolutePath}"
                arguments += "-DANDROID_STL=c++_shared"
            }
        }
    }
    // Gradle wants the NDK's version as well as its folder, and the two must agree.
    val ndkHome: String? = System.getenv("NDK_HOME")
    if (ndkHome != null) {
        ndkPath = ndkHome
        val revision = file("$ndkHome/source.properties").readLines()
            .firstOrNull { it.startsWith("Pkg.Revision") }?.substringAfter("=")?.trim()
        if (revision != null) ndkVersion = revision
    }

    // youtubedl-android runs Python and QuickJS as programs from the native library folder, so the
    // libraries must be unpacked on install.
    packaging { jniLibs { useLegacyPackaging = true } }

    // The page comes from the server inside the app, over plain http to 127.0.0.1.
    buildTypes.all { manifestPlaceholders["usesCleartextTraffic"] = "true" }

    // Every release is signed with the one key, so an update installs over the app and keeps its
    // library. CI passes the key from the repository's secrets.
    System.getenv("LOOPTONE_KEYSTORE")?.let { keystore ->
        signingConfigs {
            create("looptone") {
                storeFile = file(keystore)
                storeType = "pkcs12"
                storePassword = System.getenv("LOOPTONE_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("LOOPTONE_KEY_ALIAS") ?: "looptone"
                keyPassword = System.getenv("LOOPTONE_KEYSTORE_PASSWORD")
            }
        }
        buildTypes.getByName("release").signingConfig = signingConfigs.getByName("looptone")
    }
}

dependencies {
    // Python, yt-dlp and QuickJS for Android.
    implementation("io.github.junkfood02.youtubedl-android:library:0.18.1")
    // The media notification and lock screen controls (PlaybackService).
    implementation("androidx.media:media:1.7.0")
}
