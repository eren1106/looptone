//! The server with a made-up library (../src/mock.rs), for looking at the UI. It fills the folder
//! it is given, so give it an empty one:
//!   LOOPTONE_PORT=4518 LOOPTONE_DATA_DIR=<empty folder> cargo run --features mock --example mock
//! LOOPTONE_MOCK_SONGS sets how many songs "Mock Long List" has.

use std::env;
use std::path::PathBuf;

use looptone_server::{listen, mock, Result};

fn number(name: &str, otherwise: usize) -> usize {
    env::var(name).ok().and_then(|n| n.parse().ok()).unwrap_or(otherwise)
}

async fn run() -> Result<()> {
    let port = number("LOOPTONE_PORT", 4518) as u16;
    // Never the usual folder: the owner's own library is there.
    let data_dir = env::var_os("LOOPTONE_DATA_DIR").expect("Set LOOPTONE_DATA_DIR");
    let ui = concat!(env!("CARGO_MANIFEST_DIR"), "/../../ui/dist");
    let ui = env::var_os("LOOPTONE_UI_DIR").map_or_else(|| ui.into(), PathBuf::from);
    let songs = number("LOOPTONE_MOCK_SONGS", 200);
    let server = mock::server(listen(port)?, data_dir.as_ref(), ui, songs).await?;
    println!("Mock server on http://127.0.0.1:{port}");
    server.run().await
}

#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        eprintln!("{}", e.message());
        std::process::exit(1);
    }
}
