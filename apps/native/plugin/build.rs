// Tell the app's build (tauri-build) where this plugin's Android project is, so it adds it to the
// Gradle build. Tauri's own crate does the same for its Android library.
fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        let dir = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap());
        println!(
            "cargo:android_library_path={}",
            dir.join("android").display()
        );
    }
    println!("cargo:rerun-if-changed=build.rs");
}
