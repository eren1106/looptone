// The Looptone app: a window that shows the UI of a Looptone server it runs itself. On desktop the
// server is a part of the app (apps/native/server). On Android it runs on Node inside the app: see
// the plugin in apps/native/plugin.

#[cfg(mobile)]
use tauri_plugin_looptone as mobile;

use tauri::{AppHandle, Manager, Url, WindowEvent};
#[cfg(desktop)]
use {
    std::fs::{self, File},
    std::path::{Path, PathBuf},
    tauri::{State, WebviewUrl, WebviewWindowBuilder},
};
#[cfg(mobile)]
use {
    std::net::{SocketAddr, TcpStream},
    std::thread,
    std::time::{Duration, Instant},
};

/// The same port every launch: the UI keeps its settings in localStorage, which belongs to one
/// origin, so a new port would forget them. LOOPTONE_PORT overrides it.
const DEFAULT_PORT: u16 = 4517;
#[cfg(mobile)]
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);

/// The Looptone server the app runs. Every window loads its pages from `url`, so the page and
/// /stream share one origin and Web Audio can hear the music (Phase 0, spike 2).
struct Server {
    url: Url,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![open_mini_player]);
    #[cfg(mobile)]
    let builder = builder.plugin(mobile::plugin());
    builder
        .setup(|app| {
            let port = std::env::var("LOOPTONE_PORT")
                .ok()
                .and_then(|p| p.parse().ok())
                .unwrap_or(DEFAULT_PORT);
            let url = Url::parse(&format!("http://127.0.0.1:{port}/"))?;
            app.manage(Server { url });
            #[cfg(desktop)]
            show_server(app.handle(), port);
            // Node takes a while: the main window shows "Starting Looptone…" from the bundled page
            // until the server answers.
            #[cfg(mobile)]
            {
                let handle = app.handle().clone();
                thread::spawn(move || show_server(&handle, port));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // The main window plays the music, so closing it quits the app, mini player included.
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running the Looptone app");
}

/// Start the server and show its page in the main window, or why it can't start.
fn show_server(app: &AppHandle, port: u16) {
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    let page = start_server(app, port).unwrap_or_else(|message| error_page(&message));
    if let Err(e) = main.navigate(page) {
        eprintln!("Looptone: can't show the main window's page: {e}");
    }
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

/// Wait until the server answers on `port`. `exited` says why it stopped, if it has.
#[cfg(mobile)]
fn wait_for_server(port: u16, exited: impl Fn() -> Option<String>) -> Result<(), String> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    loop {
        if TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_ok() {
            return Ok(());
        }
        if let Some(status) = exited() {
            return Err(format!("The Looptone server stopped ({status}).\n\n"));
        }
        if Instant::now() > deadline {
            return Err(format!(
                "The Looptone server didn't answer within {} s.\n\n",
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
    wait_for_server(port, || mobile::stopped(app))
        .map_err(|e| format!("{e}{}", mobile::log_tail(&started.log)))?;
    let mut page = app.state::<Server>().url.clone();
    page.query_pairs_mut().append_pair("token", &started.token);
    Ok(page)
}

/// Start the server inside the app. Returns the page to show. The error is a message for the user.
#[cfg(desktop)]
fn start_server(app: &AppHandle, port: u16) -> Result<Url, String> {
    let listener = looptone_server::listen(port).map_err(|_| {
        format!(
            "Port {port} is already in use, so Looptone can't start its server.\n\n\
             Close the program that uses it (a Looptone server started with `bun run start`?) \
             or set LOOPTONE_PORT to another port."
        )
    })?;
    let log_dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&log_dir).map_err(|e| e.to_string())?;
    let log_path = log_dir.join("server.log");
    print_to(File::create(&log_path).map_err(|e| e.to_string())?);

    let config = looptone_server::Config {
        data_dir: looptone_server::data_dir(),
        ui_dir: app
            .path()
            .resource_dir()
            .map_err(|e| e.to_string())?
            .join("ui"),
        token: None,
        yt_dlp: yt_dlp()?,
        version: app.package_info().version.to_string(),
    };
    let server = tauri::async_runtime::block_on(looptone_server::Server::open(listener, config))
        .map_err(|e| {
            format!(
                "The Looptone server can't start: {}\n\nIts log: {}",
                e.message(),
                log_path.display()
            )
        })?;
    tauri::async_runtime::spawn(async {
        if let Err(e) = server.run().await {
            eprintln!("The Looptone server stopped: {}", e.message());
        }
    });
    Ok(app.state::<Server>().url.clone())
}

/// yt-dlp and deno sit next to the app when the build had them (README.md). Otherwise the server
/// runs the yt-dlp on the PATH.
#[cfg(desktop)]
fn yt_dlp() -> Result<looptone_server::Program, String> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .ok_or("Can't find the folder Looptone runs from.")?;
    let mut program = looptone_server::Program::from_env().map_err(|e| e.message().to_string())?;
    let bundled = exe_dir.join(format!("yt-dlp{}", std::env::consts::EXE_SUFFIX));
    if bundled.exists() {
        program.path = bundled.into();
    }
    program.search_path = Some(path_with(&exe_dir)?);
    Ok(program)
}

/// Send what the app and its server print to `log`. An app with a window has nowhere else to print.
#[cfg(all(desktop, windows))]
fn print_to(log: File) {
    use std::os::windows::io::IntoRawHandle;
    use windows_sys::Win32::System::Console::{SetStdHandle, STD_ERROR_HANDLE};
    // SAFETY: a plain Win32 call on an open file that is never closed.
    unsafe { SetStdHandle(STD_ERROR_HANDLE, log.into_raw_handle()) };
}

#[cfg(all(desktop, unix))]
fn print_to(log: File) {
    use std::os::fd::AsRawFd;
    // SAFETY: a plain system call on two open files.
    unsafe { libc::dup2(log.as_raw_fd(), libc::STDERR_FILENO) };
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
