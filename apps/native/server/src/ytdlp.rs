//! Running yt-dlp, the backup for finding, playing and saving songs when YouTube itself gives none.

use std::env;
use std::ffi::OsString;
use std::future::Future;
use std::process::Stdio;
use std::sync::Arc;

use futures_util::future::BoxFuture;
use futures_util::FutureExt;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};
use tokio::process::{Child, Command};

use crate::error::{Error, Result};
use crate::toolbox::Toolbox;

pub struct Output {
    pub out: String,
    pub err: String,
    pub ok: bool,
}

/// Hears each line yt-dlp prints, as it prints it.
pub type OnLine = Box<dyn FnMut(&str) + Send>;

/// How to start yt-dlp.
#[derive(Clone, Debug, PartialEq)]
pub struct Program {
    pub path: OsString,
    /// Goes before every argument: the Android app runs yt-dlp as a script of the Python it brings.
    pub first_args: Vec<String>,
    /// What yt-dlp gets besides Looptone's own environment, such as a PATH where it finds deno.
    pub env: Vec<(String, OsString)>,
}

impl Program {
    /// LOOPTONE_YTDLP, else the yt-dlp on the PATH.
    pub fn from_env() -> Program {
        let path = env::var_os("LOOPTONE_YTDLP").unwrap_or_else(|| "yt-dlp".into());
        Program { path, first_args: vec![], env: vec![] }
    }
}

/// Where yt-dlp comes from.
pub enum Source {
    /// Looptone's own copy, which it downloads and keeps up to date (toolbox.rs).
    Own,
    /// The owner's, or the one a phone unpacks first: what needs yt-dlp waits for this, and the rest
    /// of the server doesn't.
    Given(BoxFuture<'static, Result<Program>>),
    /// There is none: an iPhone lets no app run another program. What YouTube itself doesn't give
    /// fails.
    None,
}

type Run = dyn Fn(Vec<String>, OnLine) -> BoxFuture<'static, Result<Output>> + Send + Sync;

#[derive(Clone)]
pub struct YtDlp(Arc<Run>);

impl YtDlp {
    /// Until `program` says how to start yt-dlp, everything that needs it waits.
    pub fn new(program: impl Future<Output = Result<Program>> + Send + 'static) -> YtDlp {
        let program = program.boxed().shared();
        YtDlp::found_by(move || program.clone())
    }

    /// The toolbox's yt-dlp: whichever version is the newest when it runs.
    pub fn own(toolbox: Arc<Toolbox>) -> YtDlp {
        YtDlp::found_by(move || {
            let toolbox = toolbox.clone();
            async move { toolbox.program().await }
        })
    }

    pub fn none() -> YtDlp {
        YtDlp(Arc::new(|_, _| {
            let words = "YouTube didn't answer. Check your internet connection, then try again.";
            Box::pin(async move { Err(Error::failed(words)) })
        }))
    }

    fn found_by<F>(find: impl Fn() -> F + Send + Sync + 'static) -> YtDlp
    where
        F: Future<Output = Result<Program>> + Send + 'static,
    {
        YtDlp(Arc::new(move |args, on_line| {
            let program = find();
            Box::pin(async move {
                let program = program.await?;
                let mut command = Command::new(program.path);
                command.args(program.first_args).args(args).envs(program.env);
                collect(command, on_line).await
            })
        }))
    }

    /// A stand-in for the tests and the mock server.
    #[cfg(any(test, feature = "mock"))]
    pub fn fake(
        run: impl Fn(Vec<String>, OnLine) -> BoxFuture<'static, Result<Output>> + Send + Sync + 'static,
    ) -> YtDlp {
        YtDlp(Arc::new(run))
    }

    /// Run yt-dlp and collect what it prints. Dropping the answer stops it.
    pub async fn run(&self, args: &[&str]) -> Result<Output> {
        self.run_and_hear(args, Box::new(|_| {})).await
    }

    pub async fn run_and_hear(&self, args: &[&str], on_line: OnLine) -> Result<Output> {
        let args = ["--no-update"].iter().chain(args).map(|a| (*a).to_owned()).collect();
        (self.0)(args, on_line).await
    }

    /// The one call that may change yt-dlp itself.
    pub async fn update(&self) -> Result<Output> {
        (self.0)(vec!["--update".into()], Box::new(|_| {})).await
    }
}

async fn collect(mut command: Command, on_line: OnLine) -> Result<Output> {
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command.spawn().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => {
            Error::failed("yt-dlp isn't installed. Install it, then try again.")
        }
        _ => Error::failed(format!("yt-dlp can't start: {e}")),
    })?;
    let mut family = Family::of(&child);
    let (out, err) = (child.stdout.take(), child.stderr.take());
    let read_out = async {
        Ok(match out {
            Some(out) => read_lines(out, on_line).await?,
            None => String::new(),
        })
    };
    let read_err = async {
        Ok(match err {
            Some(err) => read_all(err).await?,
            None => String::new(),
        })
    };
    let (out, err) =
        tokio::try_join!(read_out, read_err).map_err(|e: std::io::Error| Error::from(e))?;
    let ok = child.wait().await?.success();
    family.ended();
    Ok(Output { out, err, ok })
}

async fn read_all(mut from: impl AsyncRead + Unpin) -> std::io::Result<String> {
    let mut all = Vec::new();
    from.read_to_end(&mut all).await?;
    Ok(String::from_utf8_lossy(&all).into_owned())
}

/// All that `from` gives. `on_line` hears each line as soon as it ends.
async fn read_lines(from: impl AsyncRead + Unpin, mut on_line: OnLine) -> std::io::Result<String> {
    let mut from = BufReader::new(from);
    let mut all = String::new();
    let mut line = Vec::new();
    while from.read_until(b'\n', &mut line).await? > 0 {
        let text = String::from_utf8_lossy(&line);
        text.split(['\r', '\n']).filter(|l| !l.is_empty()).for_each(&mut *on_line);
        all.push_str(&text);
        line.clear();
    }
    Ok(all)
}

/// yt-dlp and the programs it starts. yt-dlp's own program is a small one that starts the real one,
/// so stopping only the process Looptone started would leave the real one running.
#[cfg(windows)]
struct Family(Option<std::os::windows::io::OwnedHandle>);

#[cfg(windows)]
impl Family {
    /// A job that Windows closes, ending every process in it, when this is dropped or when Looptone
    /// itself ends, however it ends.
    fn of(child: &Child) -> Family {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        let Some(process) = child.raw_handle() else {
            return Family(None);
        };
        // SAFETY: plain Win32 calls on a job handle this function owns and the child's live handle.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Family(None);
            }
            let job = OwnedHandle::from_raw_handle(job);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            );
            AssignProcessToJobObject(job.as_raw_handle(), process);
            Family(Some(job))
        }
    }

    fn ended(&mut self) {
        self.0 = None;
    }
}

/// The group yt-dlp was started in.
#[cfg(unix)]
struct Family(Option<i32>);

#[cfg(unix)]
impl Family {
    fn of(child: &Child) -> Family {
        Family(child.id().map(|id| id as i32))
    }

    fn ended(&mut self) {
        self.0 = None;
    }
}

#[cfg(unix)]
impl Drop for Family {
    fn drop(&mut self) {
        if let Some(group) = self.0 {
            // SAFETY: a plain signal to the process group this server started.
            unsafe { libc::killpg(group, libc::SIGKILL) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempFolder;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    /// A command line for this system's shell.
    fn shell(windows: &str, unix: &str) -> Program {
        let (path, first) =
            if cfg!(windows) { ("cmd", ["/C", windows]) } else { ("sh", ["-c", unix]) };
        let first_args = first.map(str::to_owned).to_vec();
        Program { path: path.into(), first_args, env: vec![] }
    }

    fn found(program: Program) -> YtDlp {
        YtDlp::new(async { Ok(program) })
    }

    /// A phone unpacks yt-dlp while its server already answers.
    #[tokio::test]
    async fn what_needs_yt_dlp_waits_until_it_is_there() {
        let (finds, finding) = tokio::sync::oneshot::channel();
        let yt_dlp = YtDlp::new(async { finding.await? });
        let running = yt_dlp.run(&[]);
        tokio::pin!(running);
        let early = tokio::time::timeout(Duration::from_millis(50), &mut running).await;
        assert!(early.is_err(), "ran before there was a yt-dlp");

        let mut program = shell("echo %MOCK%&", "echo $MOCK #");
        program.env = vec![("MOCK".into(), "Mock Song".into())];
        finds.send(Ok(program)).unwrap();
        assert_eq!(running.await.unwrap().out.trim(), "Mock Song");
        assert_eq!(yt_dlp.run(&[]).await.unwrap().out.trim(), "Mock Song");
    }

    #[tokio::test]
    async fn every_line_is_heard_and_both_outputs_are_kept() {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let hears = heard.clone();
        let on_line =
            Box::new(move |line: &str| hears.lock().unwrap().push(line.trim().to_owned()));
        let yt_dlp = found(shell(
            "echo one& echo two& echo bad 1>&2& exit 3&",
            "echo one; echo two; echo bad >&2; exit 3 #",
        ));
        let output = yt_dlp.run_and_hear(&[], on_line).await.unwrap();
        assert_eq!(*heard.lock().unwrap(), ["one", "two"]);
        assert_eq!((output.err.trim(), output.ok), ("bad", false));
        assert!(output.out.contains("one") && output.out.contains("two"));
    }

    #[tokio::test]
    async fn a_missing_yt_dlp_says_so() {
        let program = Program { path: "no-such-yt-dlp".into(), first_args: vec![], env: vec![] };
        let error = found(program).run(&[]).await.err().unwrap();
        assert!(error.message().contains("isn't installed"), "{error:?}");
    }

    /// The real yt-dlp is a program that starts another. The other one must end as well.
    #[tokio::test]
    async fn stopping_yt_dlp_stops_what_it_started() {
        let file = TempFolder::new().path("ticks").display().to_string();
        // An inner shell adds a line to the file, over and over.
        let windows = format!("cmd /C for /L %i in (1,1,600) do @(echo tick^>^>{file}^& ping -n 1 -w 50 127.0.0.1 ^>nul)&");
        let unix = format!("sh -c 'while true; do echo tick >> {file}; sleep 0.05; done' #");
        let yt_dlp = found(shell(&windows, &unix));
        let ticks = || std::fs::read(&file).map_or(0, |bytes| bytes.len());
        {
            let running = yt_dlp.run(&[]);
            tokio::pin!(running);
            let start = Instant::now();
            while ticks() == 0 && start.elapsed() < Duration::from_secs(10) {
                let ended = tokio::time::timeout(Duration::from_millis(20), &mut running).await;
                assert!(ended.is_err(), "the outer shell ended by itself");
            }
            assert!(ticks() > 0, "the inner shell never ran");
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        let after = ticks();
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(ticks(), after, "the inner shell still runs");
    }
}
