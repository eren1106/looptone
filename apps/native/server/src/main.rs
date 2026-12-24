//! The server on its own, without the app around it.

use std::env;
use std::path::PathBuf;
use std::process::ExitCode;

use looptone_server::{data_dir, listen, Config, Error, Program, Result, Server, Source, PORT};

/// The app's one version number lives in its own config.
const APP: &str = include_str!("../../src-tauri/tauri.conf.json");
/// The page's build. Run `bun run --cwd apps/ui build` first; in development Vite serves the page.
const UI: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../ui/dist");

async fn run() -> Result<()> {
    let port = match env::var("LOOPTONE_PORT") {
        Ok(port) => {
            port.parse().map_err(|_| Error::failed("LOOPTONE_PORT must be a port number"))?
        }
        Err(_) => PORT,
    };
    let app: serde_json::Value = serde_json::from_str(APP)?;
    let config = Config {
        data_dir: data_dir(),
        ui_dir: env::var_os("LOOPTONE_UI_DIR").map_or_else(|| UI.into(), PathBuf::from),
        token: env::var("LOOPTONE_TOKEN").ok().filter(|token| !token.is_empty()),
        yt_dlp: Source::Given(Box::pin(async { Ok(Program::from_env()) })),
        version: app["version"].as_str().unwrap_or_default().to_owned(),
    };
    let listener = listen(port).map_err(|e| Error::failed(format!("Port {port}: {e}")))?;
    let library = config.data_dir.join("looptone.db");
    let server = Server::open(listener, config).await?;
    println!("Looptone server on http://127.0.0.1:{port}");
    println!("Library: {}", library.display());
    server.run().await
}

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{}", e.message());
            ExitCode::FAILURE
        }
    }
}
