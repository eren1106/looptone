//! The app's own updates. A newer release is downloaded while the app runs, and installed when it
//! closes, so that music never stops for it. Settings › About can restart into it right away.
//! A release holds the app signed with the owner's key, and says so in latest.json (README.md).

use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use tauri::{async_runtime, AppHandle, Manager, Runtime, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

/// The app has better things to do in its first seconds.
const FIRST_LOOK: Duration = Duration::from_secs(30);
/// How long until the next look for a release, and after one that failed.
const NEXT_LOOK: Duration = Duration::from_secs(12 * 60 * 60);
const NEXT_TRY: Duration = Duration::from_secs(30 * 60);

/// A newer app, downloaded and checked.
struct Ready {
    update: Update,
    bytes: Vec<u8>,
}

#[derive(Default)]
pub struct Updates(Mutex<Option<Ready>>);

impl Updates {
    fn ready(&self) -> std::sync::MutexGuard<'_, Option<Ready>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn version(&self) -> Option<String> {
        self.ready().as_ref().map(|r| r.update.version.clone())
    }
}

/// Look for a newer release now and then, for as long as the app runs.
pub fn watch(app: AppHandle) {
    thread::spawn(move || {
        thread::sleep(FIRST_LOOK);
        loop {
            let looked = async_runtime::block_on(look(&app));
            if let Err(e) = &looked {
                eprintln!("Can't look for a newer Looptone: {e}");
            }
            thread::sleep(if looked.is_ok() { NEXT_LOOK } else { NEXT_TRY });
        }
    });
}

/// Download a newer release, when there is one that isn't here yet.
async fn look<R: Runtime>(app: &AppHandle<R>) -> Result<(), Error> {
    let Some(update) = app.updater()?.check().await? else {
        return Ok(());
    };
    let updates = app.state::<Updates>();
    if updates.version().as_ref() != Some(&update.version) {
        let bytes = update.download(|_, _| {}, || {}).await?;
        *updates.ready() = Some(Ready { update, bytes });
    }
    Ok(())
}

/// Install the newer app, if one is ready. On Windows the installer needs this app gone, so this
/// ends it.
pub fn install<R: Runtime>(app: &AppHandle<R>, then_restart: bool) {
    let ready = app.state::<Updates>().ready().take();
    if let Some(Ready { update, bytes }) = ready {
        if let Err(e) = update.restart_after_install(then_restart).install(bytes) {
            eprintln!("Can't install the newer Looptone: {e}");
        }
    }
}

/// The version that installs when the app closes, for Settings.
#[tauri::command]
pub fn ready_update(updates: State<'_, Updates>) -> Option<String> {
    updates.version()
}

/// Close the app, install the newer one and open it.
#[tauri::command]
pub fn restart_to_update(app: AppHandle) {
    install(&app, true);
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};

    /// "mock installer", signed with a key made for this test.
    const PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDc2ODA4NjA2RkFCNTczNzEKUldSeGM3WDZCb2FBZHJ3QWlLTnpYNWlDMVp2SVdnbWFVYlZzK2VjKzB2ZWo3NkY0VUFjd3Fpd0UK";
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSeGM3WDZCb2FBZHBqMEhGOU9ZK0REV2d4MThVKzNXcGUwWkJJSFBLNlFtdmVNNGRBWkNBaGZER1dUNWU5MXdYMXFDZXhhRVM0UStBeFFtaWI4aHNXZjRGdk5qcUVsU2dVPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTI3MjI3CWZpbGU6ZmlsZQpjZlhBQVB4OTVYV1JLWlp5WFJHMWd5clB5dWt5WU9YTUJncjA1NDdlN240NGVVR3BqdjNXQXNEd2ZaNGJiT293TFV4U0ZOMys4TnBSOWM4cEpqRlJEQT09Cg==";

    /// A stand-in for GitHub with a release of `version`, whose installer is `file`.
    fn github(version: &'static str, file: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let url = format!("{base}/file");
        thread::spawn(move || {
            for mut connection in listener.incoming().flatten() {
                let mut asked = [0; 2048];
                let length = connection.read(&mut asked).unwrap();
                let body = if asked[..length].starts_with(b"GET /file") {
                    file.to_owned()
                } else {
                    let app = serde_json::json!({ "url": url, "signature": SIGNATURE });
                    let systems = ["windows-x86_64", "darwin-aarch64", "linux-x86_64"];
                    let platforms: serde_json::Map<_, _> =
                        systems.map(|system| (system.to_owned(), app.clone())).into_iter().collect();
                    serde_json::json!({ "version": version, "platforms": platforms }).to_string()
                };
                let head = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
                connection.write_all((head + &body).as_bytes()).unwrap();
            }
        });
        base
    }

    /// An app of version 0.1.0 that looks for its releases at `github`.
    fn app(github: String) -> tauri::App<MockRuntime> {
        let mut context = mock_context(noop_assets());
        context.config_mut().version = Some("0.1.0".into());
        let updater = serde_json::json!({ "pubkey": PUBKEY, "endpoints": [github] });
        context.config_mut().plugins.0.insert("updater".into(), updater);
        mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .manage(Updates::default())
            .build(context)
            .unwrap()
    }

    fn looked(version: &'static str, file: &'static str) -> (Result<(), Error>, Option<String>) {
        let app = app(github(version, file));
        let looked = async_runtime::block_on(look(app.handle()));
        (looked, app.state::<Updates>().version())
    }

    #[test]
    fn only_a_newer_app_with_the_owners_signature_is_ready() {
        let (looked_at, ready) = looked("0.2.0", "mock installer");
        assert!(looked_at.is_ok(), "{looked_at:?}");
        assert_eq!(ready.as_deref(), Some("0.2.0"));
        let (looked_at, ready) = looked("0.1.0", "mock installer");
        assert!(looked_at.is_ok(), "{looked_at:?}");
        assert_eq!(ready, None);
        let (looked_at, ready) = looked("0.2.0", "another installer");
        assert!(looked_at.is_err());
        assert_eq!(ready, None);
    }
}
