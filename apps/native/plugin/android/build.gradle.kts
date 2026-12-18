// The plugin's Android library. Tauri adds it to the app's Gradle build (see ../build.rs), and
// Android merges its code, manifest, native libraries and assets into the app.
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

// What scripts/tauri.ts builds or downloads before Gradle runs: the server's Node build and the UI
// build (assets/), and nodejs-mobile (libnode/).
val prebuilt = file("prebuilt")

android {
    namespace = "app.looptone"
    compileSdk = 36

    defaultConfig {
        minSdk = 24
        // Keeps the classes Tauri and Android find by name (proguard-rules.pro).
        consumerProguardFiles("proguard-rules.pro")
        // Build for the CPU types the app is being built for (Tauri passes abiList), among those
        // nodejs-mobile ships.
        val nodeAbis = prebuilt.resolve("libnode/bin").list()?.toList().orEmpty()
        val appAbis = (findProperty("abiList") as? String)?.split(',') ?: nodeAbis
        ndk { abiFilters += appAbis.filter { it in nodeAbis } }
        externalNativeBuild {
            cmake {
                arguments += "-DLIBNODE_DIR=${prebuilt.resolve("libnode").absolutePath}"
                arguments += "-DANDROID_STL=c++_shared"
            }
        }
    }

    // ServerPlugin, NodeService, PlaybackService and MediaBridge are in src/main/java.
    // The server and the UI, which NodeService unpacks on first launch.
    sourceSets["main"].assets.srcDir(prebuilt.resolve("assets"))
    // nodejs-mobile's libnode.so, one folder per ABI.
    sourceSets["main"].jniLibs.srcDir(prebuilt.resolve("libnode/bin"))

    // liblooptone_node.so, which starts Node.
    externalNativeBuild {
        cmake { path = file("src/main/cpp/CMakeLists.txt") }
    }

    // Gradle wants the NDK's version as well as its folder, and the two must agree.
    val ndkHome: String? = System.getenv("NDK_HOME")
    if (ndkHome != null) {
        ndkPath = ndkHome
        val revision = file("$ndkHome/source.properties").readLines()
            .firstOrNull { it.startsWith("Pkg.Revision") }?.substringAfter("=")?.trim()
        if (revision != null) ndkVersion = revision
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

dependencies {
    // Tauri's Android API: Plugin, Invoke, the annotations.
    implementation(project(":tauri-android"))
    // Python, yt-dlp and QuickJS for Android.
    implementation("io.github.junkfood02.youtubedl-android:library:0.18.1")
    // The media notification and lock screen controls (PlaybackService).
    implementation("androidx.media:media:1.7.0")
    // ContextCompat.registerReceiver and NotificationCompat.
    implementation("androidx.core:core:1.13.1")
}
