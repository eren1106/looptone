//! The server on its own, without the app around it.

use std::env;
use std::net::{IpAddr, Ipv4Addr, TcpListener};
use std::path::PathBuf;
use std::process::ExitCode;

use looptone_server::{data_dir, Config, Error, Program, Result, Server, Source, PORT};

/// The app's one version number lives in its own config.
const APP: &str = include_str!("../../src-tauri/tauri.conf.json");
/// The page's build. Run `pnpm -C apps/ui build` first; in development Vite serves the page.
const UI: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../ui/dist");

/// Where to listen: this computer only, unless LOOPTONE_HOST names another address, as in Docker.
/// Others can reach that one, so it needs a key.
fn host(asked: Option<&str>, has_token: bool) -> Result<IpAddr> {
    let Some(asked) = asked else {
        return Ok(Ipv4Addr::LOCALHOST.into());
    };
    let host: IpAddr =
        asked.parse().map_err(|_| Error::failed("LOOPTONE_HOST must be an IP address"))?;
    if !host.is_loopback() && !has_token {
        return Err(Error::failed("Set LOOPTONE_TOKEN to listen beyond this computer"));
    }
    Ok(host)
}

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
    let host = host(env::var("LOOPTONE_HOST").ok().as_deref(), config.token.is_some())?;
    let listener =
        TcpListener::bind((host, port)).map_err(|e| Error::failed(format!("Port {port}: {e}")))?;
    let library = config.data_dir.join("looptone.db");
    let address = listener.local_addr()?;
    let server = Server::open(listener, config).await?;
    println!("Looptone server on http://{address}");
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_server_with_a_key_listens_beyond_this_computer() {
        assert!(host(None, false).unwrap().is_loopback());
        assert!(host(Some("127.0.0.1"), false).is_ok());
        assert!(host(Some("0.0.0.0"), false).is_err());
        assert!(host(Some("0.0.0.0"), true).is_ok());
        assert!(host(Some("looptone"), true).is_err());
    }
}
