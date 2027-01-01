//! The Looptone server: the library, YouTube Music and the songs, behind HTTP on this device only.
//! The apps run it inside their own process; main.rs runs it on its own.

mod app;
mod catalog;
mod db;
mod downloads;
mod error;
mod fetch;
mod files;
mod import;
mod jobs;
mod karaoke;
mod ladder;
mod lasting;
mod library;
mod library_routes;
mod link;
mod local;
mod lrc;
mod lyrics;
#[cfg(any(test, feature = "mock"))]
pub mod mock;
mod one_length;
mod pages;
mod rank;
mod recommend;
mod reveal;
mod song_order;
mod stats;
mod streams;
mod taste;
#[cfg(test)]
mod testing;
mod token;
mod toolbox;
mod tools;
mod types;
mod youtube;
mod ytdlp;

use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::Arc;

use axum::serve::ListenerExt;
use axum::Router;

use lasting::Lasting;
use toolbox::{Toolbox, GITHUB};
use youtube::http_client;
use ytdlp::YtDlp;

pub use db::data_dir;
pub use error::{Error, Result};
pub use lasting::Wake;
pub use token::new_token;
pub use ytdlp::{Program, Source};

/// The server's port, unless the owner picks another. The same one every time: the page keeps its
/// settings in localStorage, which belongs to one origin, so a new port would forget them.
pub const PORT: u16 = 4517;

/// Take the server's address. This device only: the server never listens on another network.
pub fn listen(port: u16) -> std::io::Result<TcpListener> {
    TcpListener::bind(("127.0.0.1", port))
}

pub struct Config {
    /// Holds the library and everything the server saves.
    pub data_dir: PathBuf,
    /// The page's build.
    pub ui_dir: PathBuf,
    /// A key every request must carry (token.rs). None on a computer.
    pub token: Option<String>,
    pub yt_dlp: Source,
    /// The app's version, for Settings.
    pub version: String,
}

/// A server with its library open, ready to answer.
pub struct Server {
    listener: TcpListener,
    router: Router,
    toolbox: Option<Arc<Toolbox>>,
    wake: Wake,
}

impl Server {
    /// Fails when the library can't be opened.
    pub async fn open(listener: TcpListener, config: Config) -> Result<Server> {
        let (yt_dlp, toolbox) = match config.yt_dlp {
            Source::Given(program) => (YtDlp::new(program), None),
            Source::None => (YtDlp::none(), None),
            Source::Own => {
                let folder = config.data_dir.join("tools");
                let toolbox = Toolbox::new(folder, http_client()?, GITHUB);
                (YtDlp::own(toolbox.clone()), Some(toolbox))
            }
        };
        let outside = app::Outside::real(yt_dlp, toolbox.clone());
        let app = app::App::new(&config.data_dir, config.version, outside)?;
        let router = app::router(app, config.ui_dir, config.token);
        Ok(Server { listener, router, toolbox, wake: Wake::default() })
    }

    /// What to call when the device may have cut the server off while the app was asleep.
    pub fn wake(&self) -> Wake {
        self.wake.clone()
    }

    /// Answer requests for as long as the program runs.
    pub async fn run(self) -> Result<()> {
        if let Some(toolbox) = self.toolbox {
            tokio::spawn(toolbox.keep_new());
        }
        self.listener.set_nonblocking(true)?;
        // Send every piece at once: a small one must not wait for the page to confirm the last.
        let listener = tokio::net::TcpListener::from_std(self.listener)?;
        let listener = Lasting::new(listener, self.wake)?.tap_io(|connection| {
            let _ = connection.set_nodelay(true);
        });
        Ok(axum::serve(listener, self.router).await?)
    }
}
