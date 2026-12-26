// The plugin's Android library. Tauri adds it to the app's Gradle build (see ../build.rs), and
// Android merges its code, manifest, native libraries and assets into the app.
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.looptone"
    compileSdk = 36

    defaultConfig {
        minSdk = 24
        // Keeps the classes Tauri and Android find by name (proguard-rules.pro).
        consumerProguardFiles("proguard-rules.pro")
    }

    // The UI build, which scripts/tauri.ts puts here before Gradle runs and ServerPlugin unpacks on
    // the phone.
    sourceSets["main"].assets.srcDir("prebuilt/assets")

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
    // The parent of the app's theme (res/values/splash.xml), as in Tauri's Android project.
    implementation("com.google.android.material:material:1.12.0")
}
