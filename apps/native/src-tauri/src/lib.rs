// The Looptone app: a window that shows the UI of a Looptone server, which is a part of the app
// (apps/native/server). What only Android needs is in the plugin in apps/native/plugin; what only an
// iPhone needs is in ios.rs.

#[cfg(target_os = "ios")]
mod ios;
#[cfg(desktop)]
mod updates;

#[cfg(target_os = "ios")]
use ios::config;
#[cfg(desktop)]
use looptone_server::{Config, Program, Source};
use tauri::{
    async_runtime, AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
#[cfg(target_os = "android")]
use tauri_plugin_looptone::{config, plugin};
#[cfg(desktop)]
use {
    std::fs::{self, File},
    tauri::State,
};

/// The Looptone server the app runs. Every window loads its pages from `url`, so the page and
/// /stream share one origin and Web Audio can hear the music (Phase 0, spike 2).
struct Server {
    url: Url,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    use_fast_graphics_card();
    #[cfg(all(target_os = "ios", feature = "mock"))]
    if let Some(log) = std::env::var_os("LOOPTONE_LOG") {
        print_to(std::fs::File::create(log).expect("the log's folder is there"));
    }
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .invoke_handler(tauri::generate_handler![
            open_mini_player,
            updates::ready_update,
            updates::restart_to_update
        ]);
    #[cfg(target_os = "android")]
    let builder = builder.plugin(plugin());
    #[cfg(target_os = "ios")]
    let builder = builder
        .invoke_handler(tauri::generate_handler![
            ios::player,
            ios::karaoke_sound,
            ios::match_page
        ])
        // iOS may end the page to free memory while another app is on the screen.
        .on_web_content_process_terminate(|page| {
            let _ = page.reload();
        });
    builder
        .setup(|app| {
            let port = std::env::var("LOOPTONE_PORT")
                .ok()
                .and_then(|p| p.parse().ok())
                .unwrap_or(looptone_server::PORT);
            let url = Url::parse(&format!("http://127.0.0.1:{port}/"))?;
            app.manage(Server { url });
            #[cfg(desktop)]
            show_server(app.handle(), port);
            // A build of the owner's own, in development, stays as it is.
            #[cfg(desktop)]
            if !cfg!(debug_assertions) {
                updates::watch(app.handle().clone());
            }
            // After an install or an update the phone unpacks the UI first, which can take a second.
            #[cfg(mobile)]
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || show_server(&handle, port));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // The main window plays the music, so closing it quits the app, mini player included.
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
            #[cfg(target_os = "ios")]
            if matches!(event, WindowEvent::Resumed) {
                ios::shown_again(window.app_handle());
            }
        })
        .build(tauri::generate_context!())
        .expect("error while starting the Looptone app")
        .run(|_app, _event| {
            #[cfg(desktop)]
            if let tauri::RunEvent::Exit = _event {
                updates::install(_app, false);
            }
        });
}

/// On a laptop with two graphics cards, WebView2 runs on the slow one, which also draws the screen.
/// Karaoke's model keeps that one so busy that every window stutters, and Windows ignores the page's
/// own wish for the fast one (WebGPU's `powerPreference`). WebView2 adds this variable to the
/// arguments each window gives it, so it must be set before the first window opens.
#[cfg(windows)]
fn use_fast_graphics_card() {
    const ARGUMENTS: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    let given = std::env::var(ARGUMENTS).unwrap_or_default();
    std::env::set_var(ARGUMENTS, format!("{given} --force_high_performance_gpu"));
}

/// Start the server and show its page in the main window, or why it can't start.
fn show_server(app: &AppHandle, port: u16) {
    let page = start_server(app, port).unwrap_or_else(|message| error_page(&message));
    if let Err(e) = show(app, page) {
        eprintln!("Looptone: can't show the main window's page: {e}");
    }
}

#[cfg(desktop)]
fn show(app: &AppHandle, page: Url) -> tauri::Result<()> {
    match app.get_webview_window("main") {
        Some(main) => main.navigate(page),
        None => Ok(()),
    }
}

/// A phone's main window opens on `page` itself (tauri.android.conf.json and tauri.ios.conf.json
/// make none before it).
/// Android loads a window's first page late, so one shown until the server is ready could replace
/// the server's page and stay. The Back button could return to it too. The phone
/// keeps its splash screen until `page` says that it shows (Splash.kt).
#[cfg(target_os = "android")]
fn show(app: &AppHandle, page: Url) -> tauri::Result<()> {
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(page)).build()?;
    Ok(())
}

/// The window is made and set up in one go on the main thread. In between, iOS could lay the page out
/// without the space behind the clock and the home bar, and the page would stay that much too short.
#[cfg(target_os = "ios")]
fn show(app: &AppHandle, page: Url) -> tauri::Result<()> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let window = WebviewWindowBuilder::new(&handle, "main", WebviewUrl::External(page))
            // The page's own color, as on the launch screen, so that nothing flashes before it shows.
            .background_color(tauri::window::Color(0x0F, 0x0C, 0x0C, 0xFF))
            .build()
            .and_then(|window| ios::set_up(&window).map(|()| window));
        match window {
            Ok(_window) => {
                #[cfg(feature = "mock")]
                ios::try_out(_window);
            }
            Err(e) => eprintln!("Looptone: can't show the main window: {e}"),
        }
    })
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

/// Start the server inside the app. Returns the page to show: the server's address, with its secret
/// key on a phone. The error is a message for the user.
fn start_server(app: &AppHandle, port: u16) -> Result<Url, String> {
    let listener = looptone_server::listen(port).map_err(|_| {
        format!(
            "Port {port} is already in use, so Looptone can't start its server.\n\n\
             Close the program that uses it (a Looptone server run from source?) \
             or set LOOPTONE_PORT to another port."
        )
    })?;
    #[cfg(desktop)]
    keep_log(app)?;
    let config = config(app)?;
    let mut page = app.state::<Server>().url.clone();
    if let Some(token) = &config.token {
        page.query_pairs_mut().append_pair("token", token);
    }
    #[cfg(target_os = "ios")]
    let songs = ios::Songs {
        server: page.join("/").expect("a path"),
        token: config.token.clone(),
    };
    let server = async_runtime::block_on(async {
        #[cfg(feature = "mock")]
        if std::env::var_os("LOOPTONE_MOCK").is_some() {
            let data = config.data_dir.join("mock");
            let _ = std::fs::remove_dir_all(&data);
            return looptone_server::mock::server(listener, &data, config.ui_dir, 200).await;
        }
        looptone_server::Server::open(listener, config).await
    })
    .map_err(|e| format!("The Looptone server can't start: {}", e.message()))?;
    #[cfg(target_os = "ios")]
    ios::start_player(app, songs, server.wake());
    async_runtime::spawn(async {
        if let Err(e) = server.run().await {
            eprintln!("The Looptone server stopped: {}", e.message());
        }
    });
    Ok(page)
}

/// The server's settings on a computer.
#[cfg(desktop)]
fn config(app: &AppHandle) -> Result<Config, String> {
    let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
    Ok(Config {
        data_dir: looptone_server::data_dir(),
        ui_dir: resources.join("ui"),
        token: None,
        yt_dlp: yt_dlp(),
        version: app.package_info().version.to_string(),
    })
}

/// The server downloads yt-dlp and keeps it up to date, unless the owner names one of their own.
#[cfg(desktop)]
fn yt_dlp() -> Source {
    match std::env::var_os("LOOPTONE_YTDLP") {
        Some(_) => Source::Given(Box::pin(async { Ok(Program::from_env()) })),
        None => Source::Own,
    }
}

/// Keep what the app and its server print in a file. A program with a window has nowhere else to
/// print. On a phone it goes to Android's own log.
#[cfg(desktop)]
fn keep_log(app: &AppHandle) -> Result<(), String> {
    let folder = app.path().app_log_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    print_to(File::create(folder.join("server.log")).map_err(|e| e.to_string())?);
    Ok(())
}

#[cfg(all(desktop, windows))]
fn print_to(log: File) {
    use std::os::windows::io::IntoRawHandle;
    use windows_sys::Win32::System::Console::{SetStdHandle, STD_ERROR_HANDLE};
    // SAFETY: a plain Win32 call on an open file that is never closed.
    unsafe { SetStdHandle(STD_ERROR_HANDLE, log.into_raw_handle()) };
}

#[cfg(all(unix, any(desktop, all(target_os = "ios", feature = "mock"))))]
fn print_to(log: std::fs::File) {
    use std::os::fd::AsRawFd;
    // SAFETY: a plain system call on two open files.
    unsafe { libc::dup2(log.as_raw_fd(), libc::STDERR_FILENO) };
}

/// A page that shows `message`. A data URL, so it shows even before the bundled page has loaded.
/// Its script ends the phone's splash screen, as the UI does (apps/ui/src/player/androidMedia.ts).
fn error_page(message: &str) -> Url {
    let html = format!(
        "<!doctype html><meta charset=utf-8><title>Looptone</title>\
         <body style=\"margin:0;height:100vh;display:grid;place-items:center;background:#000;\
         color:#bbb;font:15px system-ui,sans-serif\"><p style=\"max-width:36em;padding:0 2em;\
         line-height:1.5;white-space:pre-wrap\">{}</p>\
         <script>window.LooptoneAndroid?.shown()</script>",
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
