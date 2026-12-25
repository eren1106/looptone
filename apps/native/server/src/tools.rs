//! YouTube changes often break old copies of yt-dlp. This says how old the one here is, and updates
//! it: Looptone's own through the toolbox, the owner's in place, when that one can update itself.

use std::sync::Arc;
use std::time::Duration;

use chrono::{Days, NaiveDate, Utc};
use reqwest::Client;
use serde::Serialize;
use serde_json::Value;

use crate::error::{Error, Result};
use crate::jobs::{Jobs, Kept};
use crate::toolbox::Toolbox;
use crate::youtube::unreachable;
use crate::ytdlp::{Output, YtDlp};

/// Says which yt-dlp is the newest.
pub const LATEST_URL: &str = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";
/// GitHub is asked at most this often: a release a few hours old can wait.
const KEEP: Duration = Duration::from_secs(6 * 60 * 60);
/// yt-dlp warns that a copy is too old from this age on.
const MAX_AGE: Days = Days::new(90);

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Status {
    /// None when yt-dlp isn't installed.
    pub version: Option<String>,
    /// None when GitHub can't be asked.
    pub latest: Option<String>,
    pub outdated: bool,
    /// It is Looptone's own copy, which is kept up to date without asking.
    pub managed: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Update {
    pub ok: bool,
    /// Why it failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub status: Status,
}

/// The day a version was released: "2026.08.19" and "2026.08.19.1" are 19 August 2026.
fn released(version: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(version.get(..10)?, "%Y.%m.%d").ok()
}

/// A version's parts, to put versions in order: yt-dlp's are dates with an optional build number,
/// and deno's are like "v2.9.10".
pub fn version_numbers(version: &str) -> Vec<u64> {
    version.trim_start_matches('v').split('.').map(|n| n.parse().unwrap_or(0)).collect()
}

fn is_older(version: &str, than: &str) -> bool {
    version_numbers(version) < version_numbers(than)
}

fn is_outdated(version: Option<&str>, latest: Option<&str>, today: NaiveDate) -> bool {
    match (version, latest) {
        (None, _) => false,
        (Some(version), Some(latest)) => is_older(version, latest),
        (Some(version), None) => released(version).is_some_and(|day| day + MAX_AGE < today),
    }
}

/// The line that says why an update failed, without yt-dlp's "ERROR: " in front.
fn reason(said: &str) -> String {
    let mut lines =
        said.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("WARNING:"));
    let last = lines.next_back().unwrap_or("yt-dlp did not say why");
    last.strip_prefix("ERROR:").unwrap_or(last).trim().to_owned()
}

pub struct Tools {
    yt_dlp: YtDlp,
    /// Holds yt-dlp when it is Looptone's own.
    toolbox: Option<Arc<Toolbox>>,
    http: Client,
    latest_url: String,
    latest: Kept<String>,
    updating: Jobs<(), Update>,
}

impl Tools {
    pub fn new(
        yt_dlp: YtDlp,
        toolbox: Option<Arc<Toolbox>>,
        http: Client,
        latest_url: &str,
    ) -> Arc<Tools> {
        let (latest, updating) = (Kept::new(KEEP), Jobs::default());
        let latest_url = latest_url.into();
        Arc::new(Tools { yt_dlp, toolbox, http, latest_url, latest, updating })
    }

    async fn installed(&self) -> Option<String> {
        // Asking it would download it.
        if let Some(toolbox) = &self.toolbox {
            return toolbox.version();
        }
        let output = self.yt_dlp.run(&["--version"]).await.ok().filter(|output| output.ok)?;
        Some(output.out.trim().to_owned()).filter(|version| !version.is_empty())
    }

    async fn newest(&self) -> Option<String> {
        let ask = self.http.get(&self.latest_url).timeout(Duration::from_secs(10));
        let ask =
            ask.header("accept", "application/vnd.github+json").header("user-agent", "Looptone");
        let read = async move {
            let answer = ask
                .send()
                .await
                .and_then(reqwest::Response::error_for_status)
                .map_err(unreachable)?;
            let release: Value =
                serde_json::from_slice(&answer.bytes().await.map_err(unreachable)?)?;
            let tag = release["tag_name"].as_str().filter(|tag| released(tag).is_some());
            tag.map(str::to_owned).ok_or_else(|| Error::failed("GitHub names no yt-dlp release"))
        };
        self.latest.get("", read).await.ok()
    }

    pub async fn status(&self) -> Status {
        let (version, latest) = tokio::join!(self.installed(), self.newest());
        let outdated = is_outdated(version.as_deref(), latest.as_deref(), Utc::now().date_naive());
        Status { version, latest, outdated, managed: self.toolbox.is_some() }
    }

    async fn renew(&self) -> Result<Output> {
        let Some(toolbox) = &self.toolbox else {
            return self.yt_dlp.update().await;
        };
        toolbox.renew().await?;
        Ok(Output { out: String::new(), err: String::new(), ok: true })
    }

    /// One update at a time: a second click waits for the first.
    pub async fn update(self: &Arc<Self>) -> Result<Update> {
        let me = self.clone();
        let update = async move {
            let message = match me.renew().await {
                Ok(output) if output.ok => None,
                Ok(output) => Some(reason(&format!("{}\n{}", output.out, output.err))),
                Err(e) => Some(e.message().to_owned()),
            };
            Ok(Update { ok: message.is_none(), message, status: me.status().await })
        };
        self.updating.run((), update).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::lock;
    use crate::testing::{serve, TempFolder};
    use crate::youtube::http_client;
    use axum::routing::get;
    use axum::{Json, Router};
    use futures_util::FutureExt;
    use serde_json::json;
    use std::sync::Mutex;

    const NEW: &str = "2999.12.01";

    #[test]
    fn versions_are_dates_with_a_build_number_after() {
        assert!(is_older("2026.08.19", "2026.12.01"));
        assert!(!is_older("2026.12.01", "2026.12.01"));
        assert!(is_older("2026.12.01", "2026.12.01.1"));
        assert!(!is_older("2026.12.01.1", "2026.12.01"));
    }

    #[test]
    fn out_of_date_is_a_newer_release_or_90_days_when_github_cannot_say() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 6).unwrap();
        for (version, latest, want) in [
            (Some("2026.08.19"), Some("2026.12.01"), true),
            (Some("2026.12.04"), Some("2026.12.05"), true),
            (Some("2026.12.01"), Some("2026.12.01"), false),
            (Some("2026.08.19"), None, true),
            (Some("2026.11.20"), None, false),
            (None, Some("2026.12.01"), false),
        ] {
            assert_eq!(is_outdated(version, latest, today), want, "{version:?} {latest:?}");
        }
    }

    #[test]
    fn a_failed_update_gives_yt_dlps_reason() {
        assert_eq!(
            reason("Checking\nWARNING: old\nERROR: Use pip to update\n"),
            "Use pip to update"
        );
        assert_eq!(reason("WARNING: old\n"), "yt-dlp did not say why");
    }

    /// An installed yt-dlp whose update ends like this, and every call made to it.
    async fn setup(update: Result<(), &'static str>) -> (Arc<Tools>, Arc<Mutex<Vec<String>>>) {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let heard = calls.clone();
        let run = move |args: Vec<String>, _| {
            let call = args.last().cloned().unwrap();
            let mut calls = lock(&heard);
            let updated = update.is_ok() && calls.contains(&"--update".to_owned());
            let version = if updated { NEW } else { "2026.08.19" };
            let err = if call == "--update" { update.err() } else { None };
            calls.push(call);
            let output = Output {
                out: format!("{version}\n"),
                err: err.unwrap_or_default().into(),
                ok: err.is_none(),
            };
            async move { Ok(output) }.boxed()
        };
        let release = get(|| async { Json(json!({ "tag_name": NEW })) });
        let url = serve(Router::new().route("/", release)).await;
        (Tools::new(YtDlp::fake(run), None, http_client().unwrap(), &url), calls)
    }

    #[tokio::test]
    async fn an_update_moves_to_the_newest_version_once_for_two_clicks() {
        let (tools, calls) = setup(Ok(())).await;
        let status = |version: &str, outdated| Status {
            version: Some(version.into()),
            latest: Some(NEW.into()),
            outdated,
            managed: false,
        };
        assert_eq!(tools.status().await, status("2026.08.19", true));
        let (one, two) = tokio::join!(tools.update(), tools.update());
        assert_eq!(one, Ok(Update { ok: true, message: None, status: status(NEW, false) }));
        assert_eq!(one, two);
        assert_eq!(lock(&calls).iter().filter(|call| *call == "--update").count(), 1);
    }

    #[tokio::test]
    async fn looptones_own_copy_is_not_asked_and_not_downloaded_to_know_its_version() {
        let never = YtDlp::fake(|args, _| panic!("ran yt-dlp {args:?}"));
        let (http, nowhere) = (http_client().unwrap(), "http://no-such-host.invalid");
        let folder = TempFolder::new();
        let toolbox = Toolbox::new(folder.path("tools"), http.clone(), nowhere);
        let tools = Tools::new(never, Some(toolbox), http, nowhere);
        let nothing = Status { version: None, latest: None, outdated: false, managed: true };
        assert_eq!(tools.status().await, nothing);
        let update = tools.update().await.unwrap();
        assert!(!update.ok && update.message.unwrap().starts_with("No answer"));
        folder.write("tools/yt-dlp/2026.08.19/.whole", b"");
        assert_eq!(tools.status().await.version.as_deref(), Some("2026.08.19"));
    }

    #[tokio::test]
    async fn a_refused_update_keeps_the_old_version() {
        let (tools, _) = setup(Err("ERROR: Mock reason")).await;
        let update = tools.update().await.unwrap();
        assert_eq!((update.ok, update.message.as_deref()), (false, Some("Mock reason")));
        assert!(update.status.outdated);
        let missing =
            YtDlp::fake(|_, _| async { Err(Error::failed("yt-dlp isn't installed.")) }.boxed());
        let nowhere = "http://no-such-host.invalid";
        let tools = Tools::new(missing, None, http_client().unwrap(), nowhere);
        let nothing = Status { version: None, latest: None, outdated: false, managed: false };
        assert_eq!(tools.status().await, nothing);
        assert_eq!(
            tools.update().await.unwrap().message.as_deref(),
            Some("yt-dlp isn't installed.")
        );
    }
}
