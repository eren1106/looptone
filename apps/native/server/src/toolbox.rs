//! Looptone's own copies of yt-dlp and deno, which yt-dlp needs for YouTube. The desktop app
//! doesn't bring them: it downloads them from GitHub soon after its first start, and gets a newer
//! yt-dlp by itself, since YouTube's changes often break old ones.
//!
//! The folder holds a folder for each version, such as `yt-dlp/2026.12.12`. A new version gets its
//! own, so that one still running is never touched. `.work` holds whatever is still arriving.

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use reqwest::Client;
use serde::Deserialize;
use uuid::Uuid;
use zip::ZipArchive;

use crate::error::{Error, Result};
use crate::fetch::fetch;
use crate::jobs::Jobs;
use crate::tools::version_numbers;
use crate::youtube::unreachable;
use crate::ytdlp::Program;

/// Says what is released.
pub const GITHUB: &str = "https://api.github.com";
/// The app has better things to do in its first seconds.
const FIRST_LOOK: Duration = Duration::from_secs(20);
/// How long until the next look for a newer version, and after one that failed.
const NEXT_LOOK: Duration = Duration::from_secs(12 * 60 * 60);
const NEXT_TRY: Duration = Duration::from_secs(10 * 60);
/// Lies in a version's folder once all of it is there.
const WHOLE: &str = ".whole";

/// A program released on GitHub, as a zip.
struct Tool {
    name: &'static str,
    repo: &'static str,
    /// The zip and the program in it, on this system.
    zip: &'static str,
    program: &'static str,
    /// A copy younger than this is new enough.
    lasts: Duration,
}

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// The unpacked kind: the single file unpacks itself on every run, which takes over a second.
const YT_DLP: Tool = {
    let (zip, program) = if cfg!(windows) {
        ("yt-dlp_win.zip", "yt-dlp.exe")
    } else if cfg!(target_os = "macos") {
        ("yt-dlp_macos.zip", "yt-dlp_macos")
    } else {
        ("yt-dlp_linux.zip", "yt-dlp_linux")
    };
    Tool { name: "yt-dlp", repo: "yt-dlp/yt-dlp", zip, program, lasts: Duration::ZERO }
};

/// Any recent deno will do, and it is a big download for something released every week or two.
const DENO: Tool = {
    let arm = cfg!(target_arch = "aarch64");
    let (zip, program) = if cfg!(windows) {
        ("deno-x86_64-pc-windows-msvc.zip", "deno.exe")
    } else if cfg!(target_os = "macos") {
        let zip =
            if arm { "deno-aarch64-apple-darwin.zip" } else { "deno-x86_64-apple-darwin.zip" };
        (zip, "deno")
    } else if arm {
        ("deno-aarch64-unknown-linux-gnu.zip", "deno")
    } else {
        ("deno-x86_64-unknown-linux-gnu.zip", "deno")
    };
    Tool { name: "deno", repo: "denoland/deno", zip, program, lasts: DAY.saturating_mul(180) }
};

/// What GitHub says of a release.
#[derive(Deserialize)]
struct Release {
    tag_name: String,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    /// "sha256:" and the file's fingerprint.
    digest: Option<String>,
}

pub struct Toolbox {
    folder: PathBuf,
    http: Client,
    github: String,
    renewing: Jobs<(), ()>,
}

impl Toolbox {
    /// `folder` is Looptone's own, and nothing runs from it yet. `github` is GITHUB, or a
    /// stand-in's address in the tests.
    pub fn new(folder: PathBuf, http: Client, github: &str) -> Arc<Toolbox> {
        let toolbox = Toolbox { folder, http, github: github.into(), renewing: Jobs::default() };
        toolbox.tidy();
        Arc::new(toolbox)
    }

    fn work(&self) -> PathBuf {
        self.folder.join(".work")
    }

    /// Every version of a tool that is all there, the newest last.
    fn copies(&self, tool: &Tool) -> Vec<(String, PathBuf)> {
        let versions = fs::read_dir(self.folder.join(tool.name)).into_iter().flatten().flatten();
        let mut copies: Vec<_> = versions
            .filter(|version| version.path().join(WHOLE).exists())
            .map(|version| (version.file_name().to_string_lossy().into_owned(), version.path()))
            .collect();
        copies.sort_by_key(|(version, _)| version_numbers(version));
        copies
    }

    fn newest(&self, tool: &Tool) -> Option<(String, PathBuf)> {
        self.copies(tool).pop()
    }

    /// Delete old versions, and what a stopped download left.
    fn tidy(&self) {
        let _ = fs::remove_dir_all(self.work());
        for tool in [&YT_DLP, &DENO] {
            let newest = self.newest(tool).map(|(_, folder)| folder);
            let all = fs::read_dir(self.folder.join(tool.name)).into_iter().flatten().flatten();
            for old in all.map(|entry| entry.path()).filter(|path| Some(path) != newest.as_ref()) {
                let _ = fs::remove_dir_all(old);
            }
        }
    }

    /// The yt-dlp that is here. None until it is downloaded.
    pub fn version(&self) -> Option<String> {
        self.newest(&YT_DLP).map(|(version, _)| version)
    }

    /// How to start yt-dlp. The first time this waits until it is downloaded.
    pub async fn program(self: &Arc<Self>) -> Result<Program> {
        if self.version().is_none() {
            let renewed = self.renew().await;
            if self.version().is_none() {
                renewed?;
            }
        }
        let (_, folder) =
            self.newest(&YT_DLP).ok_or_else(|| Error::failed("yt-dlp isn't there."))?;
        let mut program =
            Program { path: folder.join(YT_DLP.program).into(), first_args: vec![], env: vec![] };
        // yt-dlp looks for deno on the PATH. Without one it still finds most songs.
        if let Some((_, deno)) = self.newest(&DENO) {
            let path = std::env::var_os("PATH").unwrap_or_default();
            let folders = std::iter::once(deno).chain(std::env::split_paths(&path));
            program.env.push(("PATH".into(), std::env::join_paths(folders)?));
        }
        Ok(program)
    }

    /// Download what is missing, and a newer yt-dlp when there is one. Asking while it runs waits
    /// for the same download.
    pub async fn renew(self: &Arc<Self>) -> Result<()> {
        let me = self.clone();
        let both = async move {
            let (yt_dlp, deno) = tokio::join!(me.get(&YT_DLP), me.get(&DENO));
            yt_dlp.and(deno)
        };
        self.renewing.run((), both).await
    }

    /// Renew now and then, for as long as the app runs.
    pub async fn keep_new(self: Arc<Self>) {
        tokio::time::sleep(FIRST_LOOK).await;
        loop {
            let renewed = self.renew().await;
            if let Err(e) = &renewed {
                eprintln!("Can't get the newest yt-dlp: {}", e.message());
            }
            tokio::time::sleep(if renewed.is_ok() { NEXT_LOOK } else { NEXT_TRY }).await;
        }
    }

    /// Download a tool's newest release, unless what is here is new enough.
    async fn get(&self, tool: &Tool) -> Result<()> {
        let have = self.newest(tool);
        if have.as_ref().is_some_and(|(_, folder)| age(folder) < tool.lasts) {
            return Ok(());
        }
        let release = self.released(tool).await?;
        let version = &release.tag_name;
        if have.is_some_and(|(have, _)| version_numbers(&have) >= version_numbers(version)) {
            return Ok(());
        }
        // The version names a folder.
        if !version.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
            return Err(Error::failed(format!("{version} is no version of {}", tool.name)));
        }
        let missing = || Error::failed(format!("{version} of {} has no {}", tool.name, tool.zip));
        let asset =
            release.assets.iter().find(|asset| asset.name == tool.zip).ok_or_else(missing)?;
        let sha256 = asset.digest.as_ref().and_then(|digest| digest.strip_prefix("sha256:"));
        let sha256 = sha256.ok_or_else(missing)?;

        fs::create_dir_all(self.work())?;
        let zip = self.work().join(Uuid::new_v4().to_string());
        let url = &asset.browser_download_url;
        let fetched = fetch(&self.http, url, sha256, tool.name, &zip, |_| {}).await;
        let folder = self.folder.join(tool.name).join(version);
        let unpacked = match fetched {
            Ok(()) => {
                let zip = zip.clone();
                tokio::task::spawn_blocking(move || unpack(&zip, &folder)).await?
            }
            Err(e) => Err(e),
        };
        let _ = fs::remove_file(&zip);
        unpacked
    }

    async fn released(&self, tool: &Tool) -> Result<Release> {
        let url = format!("{}/repos/{}/releases/latest", self.github, tool.repo);
        let ask = self.http.get(url).timeout(Duration::from_secs(10));
        let ask =
            ask.header("accept", "application/vnd.github+json").header("user-agent", "Looptone");
        let answer =
            ask.send().await.and_then(reqwest::Response::error_for_status).map_err(unreachable)?;
        answer.json().await.map_err(unreachable)
    }
}

/// How long ago a version was downloaded.
fn age(folder: &Path) -> Duration {
    let made = fs::metadata(folder.join(WHOLE)).and_then(|whole| whole.modified());
    made.ok().and_then(|made| made.elapsed().ok()).unwrap_or_default()
}

/// Unpack a zip into a new folder.
fn unpack(zip: &Path, folder: &Path) -> Result<()> {
    // What a stopped Looptone left half unpacked.
    let _ = fs::remove_dir_all(folder);
    fs::create_dir_all(folder)?;
    ZipArchive::new(File::open(zip)?)?.extract(folder)?;
    File::create(folder.join(WHOLE))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::lock;
    use crate::testing::{serve, TempFolder};
    use crate::youtube::http_client;
    use axum::extract::{Path as Named, State};
    use axum::http::StatusCode;
    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::{json, Value};
    use sha2::{Digest, Sha256};
    use std::io::Write;
    use std::sync::Mutex;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    /// A stand-in for GitHub with a release of each tool.
    struct Github {
        base: String,
        yt_dlp: &'static str,
        deno: &'static str,
        /// The fingerprint every file should have, when it isn't its own.
        wrong: Option<&'static str>,
        /// The files downloaded.
        asked: Vec<String>,
    }

    type Shared = Arc<Mutex<Github>>;

    /// A zip with one program, which says its version, and a file in a folder beside it.
    fn zipped(program: &str, version: &str) -> Vec<u8> {
        let mut zip = ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().unix_permissions(0o755);
        for (name, text) in [(program, version), ("_internal/part", "mock part")] {
            zip.start_file(name, options).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn file(github: &Github, tool: &Tool) -> Vec<u8> {
        let version = if tool.name == DENO.name { github.deno } else { github.yt_dlp };
        zipped(tool.program, version)
    }

    async fn release(
        State(github): State<Shared>,
        Named((_, repo)): Named<(String, String)>,
    ) -> Json<Value> {
        let github = lock(&github);
        let tool = if repo == "deno" { &DENO } else { &YT_DLP };
        let sha256 = format!("{:x}", Sha256::digest(file(&github, tool)));
        Json(json!({
            "tag_name": if repo == "deno" { github.deno } else { github.yt_dlp },
            "assets": [
                { "name": "another.zip", "browser_download_url": "", "digest": null },
                {
                    "name": tool.zip,
                    "browser_download_url": format!("{}/files/{}", github.base, tool.name),
                    "digest": format!("sha256:{}", github.wrong.unwrap_or(&sha256)),
                },
            ],
        }))
    }

    async fn download(
        State(github): State<Shared>,
        Named(name): Named<String>,
    ) -> Result<Vec<u8>, StatusCode> {
        let mut github = lock(&github);
        github.asked.push(name.clone());
        Ok(file(&github, if name == DENO.name { &DENO } else { &YT_DLP }))
    }

    async fn setup() -> (Arc<Toolbox>, Shared, TempFolder) {
        let github = Arc::new(Mutex::new(Github {
            base: String::new(),
            yt_dlp: "2026.12.12",
            deno: "v2.9.10",
            wrong: None,
            asked: vec![],
        }));
        let app = Router::new()
            .route("/repos/{owner}/{repo}/releases/latest", get(release))
            .route("/files/{name}", get(download))
            .with_state(github.clone());
        let base = serve(app).await;
        lock(&github).base = base.clone();
        let folder = TempFolder::new();
        let toolbox = Toolbox::new(folder.path("tools"), http_client().unwrap(), &base);
        (toolbox, github, folder)
    }

    fn says(program: &Program) -> String {
        fs::read_to_string(&program.path).unwrap()
    }

    #[tokio::test]
    async fn the_first_one_who_needs_yt_dlp_waits_for_its_download() {
        let (toolbox, github, folder) = setup().await;
        assert_eq!(toolbox.version(), None);
        let (one, two) = tokio::join!(toolbox.program(), toolbox.program());
        let program = one.unwrap();
        assert_eq!(program, two.unwrap());
        assert_eq!(says(&program), "2026.12.12");
        assert_eq!(toolbox.version().as_deref(), Some("2026.12.12"));
        assert!(folder.path("tools/yt-dlp/2026.12.12/_internal/part").exists());
        let (name, path) = &program.env[0];
        assert_eq!(name, "PATH");
        let first = std::env::split_paths(path).next().unwrap();
        assert_eq!(first, folder.path("tools/deno/v2.9.10"));
        assert!(first.join(DENO.program).exists());
        // Once each, for two that asked, and not again.
        toolbox.program().await.unwrap();
        toolbox.renew().await.unwrap();
        let mut asked = lock(&github).asked.clone();
        asked.sort();
        assert_eq!(asked, ["deno", "yt-dlp"]);
        assert_eq!(fs::read_dir(folder.path("tools/.work")).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn a_newer_yt_dlp_takes_over_and_the_old_one_goes_at_the_next_start() {
        let (toolbox, github, folder) = setup().await;
        toolbox.renew().await.unwrap();
        // By number, not by letter, and deno's copy is new enough.
        (lock(&github).yt_dlp, lock(&github).deno) = ("2026.12.12.10", "v3.0.0");
        toolbox.renew().await.unwrap();
        assert_eq!(says(&toolbox.program().await.unwrap()), "2026.12.12.10");
        lock(&github).yt_dlp = "2026.12.12.9";
        toolbox.renew().await.unwrap();
        assert_eq!(toolbox.version().as_deref(), Some("2026.12.12.10"));
        // The old one may still run.
        assert!(folder.path("tools/yt-dlp/2026.12.12").exists());
        fs::create_dir_all(folder.path("tools/yt-dlp/2027.01.01")).unwrap();
        let toolbox = Toolbox::new(folder.path("tools"), http_client().unwrap(), "");
        let left: Vec<_> = fs::read_dir(folder.path("tools/yt-dlp"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(left, ["2026.12.12.10"], "old and half unpacked ones go");
        assert_eq!(says(&toolbox.program().await.unwrap()), "2026.12.12.10", "GitHub isn't asked");
    }

    #[tokio::test]
    async fn a_file_that_is_not_the_expected_one_is_not_kept() {
        let (toolbox, github, folder) = setup().await;
        lock(&github).wrong = Some("00");
        let error = toolbox.program().await.unwrap_err();
        assert!(error.message().contains("isn't the expected file"), "{error:?}");
        assert_eq!(toolbox.version(), None);
        assert_eq!(fs::read_dir(folder.path("tools/.work")).unwrap().count(), 0);
        lock(&github).wrong = None;
        assert!(toolbox.program().await.is_ok(), "the next one tries again");
    }

    #[tokio::test]
    async fn without_github_the_copy_that_is_here_still_runs() {
        let (toolbox, _, folder) = setup().await;
        toolbox.renew().await.unwrap();
        let offline =
            Toolbox::new(folder.path("tools"), http_client().unwrap(), "http://no-such.invalid");
        assert!(offline.renew().await.is_err());
        assert_eq!(says(&offline.program().await.unwrap()), "2026.12.12");
    }
}
