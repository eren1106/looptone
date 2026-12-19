// The same Android Gradle plugin and Kotlin as the app's Tauri project, so it builds with that
// project's Gradle: apps/native/src-tauri/gen/android/gradlew -p spikes/android/karaoke-speed assembleDebug
plugins {
    id("com.android.application") version "9.5.2" apply false
    id("org.jetbrains.kotlin.android") version "2.2.10" apply false
}
