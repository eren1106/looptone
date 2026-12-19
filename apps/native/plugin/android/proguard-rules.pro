# Release builds shrink the app's code. Tauri finds ServerPlugin by name, Android starts the
# services by name, the page calls MediaBridge by name and JNI calls NodeService.startNode by name,
# so all of Looptone's classes stay as they are.
-keep class app.looptone.** { *; }
