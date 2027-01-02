fn main() {
    // Declaring the app's commands generates an `allow-<command>` permission for each. A page
    // served from a remote URL (the Looptone server, to Tauri) may call only commands a capability
    // grants it, so capabilities/default.json grants these to http://127.0.0.1.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "karaoke_sound",
            "match_page",
            "open_mini_player",
            "player",
            "ready_update",
            "restart_to_update",
        ]),
    ))
    .expect("failed to run tauri-build");
}
