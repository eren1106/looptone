// Android: the server runs on Node, in a process of the app's own. The Kotlin side
// (apps/desktop/android/, ServerPlugin and NodeService) unpacks the server and yt-dlp, starts Node
// with the server, and answers with the secret key the server was started with
// (apps/server/src/token.ts).

use serde::{Deserialize, Serialize};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Manager, Wry};

/// The Kotlin plugin, as registered in `plugin`.
struct ServerPlugin(PluginHandle<Wry>);

#[derive(Serialize)]
struct StartArgs {
    port: u16,
}

/// What the Kotlin side answers once Node is starting.
#[derive(Deserialize)]
pub struct Started {
    /// The key every request to the server must carry.
    pub token: String,
    /// Where Node writes what it prints, for the error page.
    pub log: String,
}

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("looptone")
        .setup(|app, api| {
            let handle = api.register_android_plugin("app.looptone", "ServerPlugin")?;
            app.manage(ServerPlugin(handle));
            Ok(())
        })
        .build()
}

/// Start the server on `port`. Node starts once per process; a second call answers with the first
/// start's key. The error is a message for the user.
pub fn start(app: &AppHandle, port: u16) -> Result<Started, String> {
    app.state::<ServerPlugin>()
        .0
        .run_mobile_plugin("startServer", StartArgs { port })
        .map_err(|e| format!("Looptone can't start its server: {e}"))
}

#[derive(Deserialize)]
struct Stopped {
    stopped: bool,
}

/// Why the server stopped, once its process has ended.
pub fn stopped(app: &AppHandle) -> Option<String> {
    let answer: Stopped = app
        .state::<ServerPlugin>()
        .0
        .run_mobile_plugin("serverStopped", ())
        .ok()?;
    answer.stopped.then(|| "its process ended".to_string())
}

/// The last lines of the server's log, for the error page.
pub fn log_tail(path: &str) -> String {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    let tail = lines[lines.len().saturating_sub(20)..].join("\n");
    if tail.is_empty() {
        "The server printed nothing.".into()
    } else {
        format!("What it printed last:\n{tail}")
    }
}
