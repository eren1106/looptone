// The Looptone app: a window that shows the UI of a Looptone server it runs itself. On desktop the
// server is a separate program (a Tauri sidecar). On Android, which can't run one, the server runs
// on Node inside the app: see the plugin in apps/native/plugin.

#[cfg(mobile)]
use tauri_plugin_looptone as mobile;

#[cfg(desktop)]
use std::net::TcpListener;
use std::net::{SocketAddr, TcpStream};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, RunEvent, Url, WindowEvent};
#[cfg(desktop)]
use {
    std::fs::{self, File},
    std::path::{Path, PathBuf},
    std::process::{Child, Command, Stdio},
    std::sync::Mutex,
    tauri::{State, WebviewUrl, WebviewWindowBuilder},
};

/// The same port every launch: the UI keeps its settings in localStorage, which belongs to one
/// origin, so a new port would forget them. LOOPTONE_PORT overrides it.
const DEFAULT_PORT: u16 = 4517;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);

/// The Looptone server the app runs. Every window loads its pages from `url`, so the page and
/// /stream share one origin and Web Audio can hear the music (Phase 0, spike 2).
struct Server {
    url: Url,
    #[cfg(desktop)]
    child: Mutex<Option<Child>>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![open_mini_player]);
    #[cfg(mobile)]
    let builder = builder.plugin(mobile::plugin());
    let app = builder
        .setup(|app| {
            let port = std::env::var("LOOPTONE_PORT")
                .ok()
                .and_then(|p| p.parse().ok())
                .unwrap_or(DEFAULT_PORT);
            let url = Url::parse(&format!("http://127.0.0.1:{port}/"))?;
            app.manage(Server {
                url: url.clone(),
                #[cfg(desktop)]
                child: Mutex::new(None),
            });
            // The main window shows "Starting Looptone…" from the bundled page until the server answers.
            let handle = app.handle().clone();
            thread::spawn(move || {
                let Some(main) = handle.get_webview_window("main") else {
                    return;
                };
                let shown = match start_server(&handle, port) {
                    Ok(page) => main.navigate(page),
                    Err(message) => main.navigate(error_page(&message)),
                };
                if let Err(e) = shown {
                    eprintln!("Looptone: can't show the main window's page: {e}");
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // The main window plays the music, so closing it quits the app, mini player included.
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building the Looptone app");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            stop_server(app);
        }
    });
}

/// Open the mini player, or bring it forward if it is already open. The UI calls this through
/// `window.__TAURI_INTERNALS__.invoke("open_mini_player")`; capabilities/default.json allows it.
/// Async, because creating a window from a synchronous command deadlocks on Windows.
#[cfg(desktop)]
#[tauri::command]
async fn open_mini_player(app: AppHandle, server: State<'_, Server>) -> Result<(), String> {
    if let Some(mini) = app.get_webview_window("mini") {
        mini.unminimize().map_err(|e| e.to_string())?;
        mini.show().map_err(|e| e.to_string())?;
        return mini.set_focus().map_err(|e| e.to_string());
    }
    let url = server.url.join("mini").map_err(|e| e.to_string())?;
    WebviewWindowBuilder::new(&app, "mini", WebviewUrl::External(url))
        .title("Looptone")
        .inner_size(360.0, 120.0)
        .resizable(false)
        .maximizable(false)
        .always_on_top(true)
        .disable_drag_drop_handler()
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Fail with a message for the user when something else already listens on `port`.
#[cfg(desktop)]
fn check_port_free(port: u16) -> Result<(), String> {
    TcpListener::bind(("127.0.0.1", port)).map(drop).map_err(|_| {
        format!(
            "Port {port} is already in use, so Looptone can't start its server.\n\n\
             Close the program that uses it (a Looptone server started with `bun run start`?) \
             or set LOOPTONE_PORT to another port."
        )
    })
}

/// Wait until the server answers on `port`. `exited` says why it stopped, if it has.
fn wait_for_server(
    port: u16,
    log: &str,
    mut exited: impl FnMut() -> Option<String>,
) -> Result<(), String> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    loop {
        if TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_ok() {
            return Ok(());
        }
        if let Some(status) = exited() {
            return Err(format!("The Looptone server stopped ({status}).\n\n{log}"));
        }
        if Instant::now() > deadline {
            return Err(format!(
                "The Looptone server didn't answer within {} s.\n\n{log}",
                STARTUP_TIMEOUT.as_secs()
            ));
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// Start the server inside the app (the plugin) and wait until it answers. Returns the page to show:
/// the server's address with the secret key it was started with. The error is a message for the user.
#[cfg(mobile)]
fn start_server(app: &AppHandle, port: u16) -> Result<Url, String> {
    // No check that the port is free: when Android brings the app back in the same process, its
    // Node is still listening there. If another app holds the port, Node's log says so.
    let started = mobile::start(app, port)?;
    // The log is read only on failure, once Node has had its chance to print.
    wait_for_server(port, "", || mobile::stopped(app))
        .map_err(|e| format!("{e}{}", mobile::log_tail(&started.log)))?;
    let mut page = app.state::<Server>().url.clone();
    page.query_pairs_mut().append_pair("token", &started.token);
    Ok(page)
}

/// Start the server next to the app's exe and wait until it answers. Returns the page to show. The
/// error is a message for the user.
#[cfg(desktop)]
fn start_server(app: &AppHandle, port: u16) -> Result<Url, String> {
    check_port_free(port)?;

    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .ok_or("Can't find the folder Looptone runs from.")?;
    let ui_dir = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("ui");
    let log_dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&log_dir).map_err(|e| e.to_string())?;
    let log_path = log_dir.join("server.log");
    let log = File::create(&log_path).map_err(|e| e.to_string())?;
    let log_copy = log.try_clone().map_err(|e| e.to_string())?;

    let mut command = Command::new(exe_dir.join(exe_name("looptone-server")));
    command
        .env("LOOPTONE_PORT", port.to_string())
        .env("LOOPTONE_UI_DIR", &ui_dir)
        .env("PATH", path_with(&exe_dir)?)
        .stdin(Stdio::null())
        .stdout(log_copy)
        .stderr(log);
    // yt-dlp and deno sit next to the app when the build had them (README.md). Otherwise the
    // server runs the yt-dlp on the PATH.
    let yt_dlp = exe_dir.join(exe_name("yt-dlp"));
    if yt_dlp.exists() {
        command.env("LOOPTONE_YTDLP", yt_dlp);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let child = command
        .spawn()
        .map_err(|e| format!("Can't start the Looptone server: {e}"))?;
    #[cfg(windows)]
    end_with_app(&child);

    let server = app.state::<Server>();
    *server.child.lock().unwrap() = Some(child);
    let log = format!("Its log: {}", log_path.display());
    wait_for_server(port, &log, || {
        server
            .child
            .lock()
            .unwrap()
            .as_mut()
            .and_then(|c| c.try_wait().ok().flatten())
            .map(|status| status.to_string())
    })?;
    Ok(server.url.clone())
}

/// On Android the server is Node inside the app's own process, so it ends with the app.
#[cfg(mobile)]
fn stop_server(_app: &AppHandle) {}

#[cfg(desktop)]
fn stop_server(app: &AppHandle) {
    let Some(server) = app.try_state::<Server>() else {
        return;
    };
    let child = server.child.lock().unwrap().take();
    if let Some(mut child) = child {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(desktop)]
fn exe_name(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

/// PATH with the app's folder first: yt-dlp looks for deno on the PATH.
#[cfg(desktop)]
fn path_with(dir: &Path) -> Result<std::ffi::OsString, String> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let dirs = std::iter::once(dir.to_path_buf()).chain(std::env::split_paths(&path));
    std::env::join_paths(dirs.collect::<Vec<PathBuf>>()).map_err(|e| e.to_string())
}

/// A page that shows `message`. A data URL, so it shows even before the bundled page has loaded.
fn error_page(message: &str) -> Url {
    let html = format!(
        "<!doctype html><meta charset=utf-8><title>Looptone</title>\
         <body style=\"margin:0;height:100vh;display:grid;place-items:center;background:#000;\
         color:#bbb;font:15px system-ui,sans-serif\"><p style=\"max-width:36em;padding:0 2em;\
         line-height:1.5;white-space:pre-wrap\">{}</p>",
        escape_html(message)
    );
    let mut encoded = String::from("data:text/html;charset=utf-8,");
    for byte in html.bytes() {
        if byte.is_ascii_alphanumeric() {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    Url::parse(&encoded).expect("a percent-encoded data URL parses")
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Put the server in a job that Windows closes when the app's process ends, however it ends, so
/// a crash or a Task Manager kill leaves no server or yt-dlp behind: the processes the server
/// starts join the job too. The job handle is never closed, so it lives as long as the app.
#[cfg(windows)]
fn end_with_app(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    // SAFETY: plain Win32 calls on a job handle this function owns and the child's live handle.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of_val(&info) as u32,
        );
        AssignProcessToJobObject(job, child.as_raw_handle() as _);
    }
}
