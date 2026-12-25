//! What the server needs to know about the phone it runs on. The Kotlin side (android/, ServerPlugin
//! and YtDlp) unpacks the UI and yt-dlp, and says where they are.

use std::collections::HashMap;
use std::path::PathBuf;

use looptone_server::{new_token, Config, Error, Program, Source};
use serde::Deserialize;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{async_runtime, AppHandle, Manager, Wry};

/// The Kotlin plugin, as registered in `plugin`.
struct ServerPlugin(PluginHandle<Wry>);

/// ServerPlugin.kt, folders.
#[derive(Deserialize)]
struct Folders {
    data: PathBuf,
    ui: PathBuf,
}

/// YtDlp.kt, prepare.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct YtDlp {
    path: String,
    first_args: Vec<String>,
    env: HashMap<String, String>,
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

/// The server's settings on this phone. The error is a message for the user.
pub fn config(app: &AppHandle) -> Result<Config, String> {
    let kotlin = app.state::<ServerPlugin>().0.clone();
    let folders: Folders = kotlin
        .run_mobile_plugin("folders", ())
        .map_err(|e| format!("Looptone can't unpack its files: {e}"))?;
    // Unpacking and updating yt-dlp takes seconds, and most songs play without it.
    let yt_dlp = async_runtime::spawn(async move {
        let found: YtDlp = kotlin
            .run_mobile_plugin_async("ytDlp", ())
            .await
            .map_err(|e| Error::failed(format!("yt-dlp can't be unpacked: {e}")))?;
        Ok(Program {
            path: found.path.into(),
            first_args: found.first_args,
            env: found
                .env
                .into_iter()
                .map(|(name, value)| (name, value.into()))
                .collect(),
        })
    });
    Ok(Config {
        data_dir: folders.data,
        ui_dir: folders.ui,
        // Any app on the phone can connect to 127.0.0.1.
        token: Some(new_token()),
        yt_dlp: Source::Given(Box::pin(async { yt_dlp.await? })),
        version: app.package_info().version.to_string(),
    })
}
