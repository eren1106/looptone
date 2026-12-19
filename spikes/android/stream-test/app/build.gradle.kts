plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.looptone.spike.stream"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.looptone.spike.stream"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "0.0.1"
        // Phones from the last several years are all arm64.
        ndk { abiFilters += "arm64-v8a" }
    }

    // youtubedl-android runs Python, QuickJS and friends as programs from the native library
    // folder, so the libraries must be unpacked on install.
    packaging { jniLibs { useLegacyPackaging = true } }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    // 0.18.1 bundles QuickJS (libqjs.so) and passes it to yt-dlp as its JavaScript runtime.
    implementation("io.github.junkfood02.youtubedl-android:library:0.18.1")
}
