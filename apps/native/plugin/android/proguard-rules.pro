# Release builds shrink the app's code. Tauri finds ServerPlugin by name, Android starts the
# services by name, the page calls MediaBridge by name and JNI calls NodeService.startNode by name,
# so all of Looptone's classes stay as they are.
-keep class app.looptone.** { *; }

# youtubedl-android unpacks Python with commons-compress, whose zip reader creates its extra-field
# classes by reflection: shrunk, they lose the constructor it calls and the server dies at start
# ("class … is not a concrete class"). These are the rules youtubedl-android asks for.
-keep class com.yausername.** { *; }
-keep class org.apache.commons.compress.archivers.zip.** { *; }
