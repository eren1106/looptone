//! The iPhone half of the app: where its files are, and the songs, which the app plays itself
//! (../player) because iOS stops a page's sound when the screen locks.

use looptone_player::{Command, Event, Made, Message, Piece, Sound, Tape};
use looptone_server::{new_token, Config, Source, Wake};
use objc2::msg_send;
use objc2::runtime::AnyObject;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, Url, WebviewWindow};

/// Where the songs come from: the server's address, and the key every request must carry.
pub struct Songs {
    pub server: Url,
    pub token: Option<String>,
}

/// The server's settings on this iPhone. The error is a message for the user.
pub fn config(app: &AppHandle) -> Result<Config, String> {
    let folder = |found: tauri::Result<std::path::PathBuf>| found.map_err(|e| e.to_string());
    Ok(Config {
        data_dir: folder(app.path().app_data_dir())?,
        ui_dir: folder(app.path().resource_dir())?.join("ui"),
        // Any app on the phone can connect to 127.0.0.1.
        token: Some(new_token()),
        yt_dlp: Source::None,
        version: app.package_info().version.to_string(),
    })
}

/// Let the page play songs, now that the server is there.
pub fn start_player(app: &AppHandle, songs: Songs, wake: Wake) {
    app.manage(songs);
    app.manage(wake.clone());
    let app = app.clone();
    let tell = move |event: Event| {
        let (Some(page), Ok(event)) = (
            app.get_webview_window("main"),
            serde_json::to_string(&event),
        ) else {
            return;
        };
        // This also wakes the page, which iOS puts to sleep while the screen is off.
        if let Err(e) = page.eval(format!("window.looptonePlayer?.({event})")) {
            eprintln!("Looptone: can't tell the page: {e}");
        }
    };
    looptone_player::start(tell, move || wake.up());
}

/// Make the page feel like an app: a swipe from the left edge goes back, since an iPhone has no Back
/// button, and the page itself keeps clear of the notch (styles.css).
pub fn set_up(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|view| {
        let view = view.inner().cast::<AnyObject>();
        /// UIScrollViewContentInsetAdjustmentNever.
        const NEVER: isize = 2;
        // SAFETY: `view` is the window's WKWebView, on the main thread, and these are its own
        // methods and its scroll view's.
        unsafe {
            let _: () = msg_send![view, setAllowsBackForwardNavigationGestures: true];
            let scroll_view: *mut AnyObject = msg_send![view, scrollView];
            let _: () = msg_send![scroll_view, setContentInsetAdjustmentBehavior: NEVER];
        }
    })
}

/// Run LOOPTONE_TRY in the page every second, and print what it answers.
#[cfg(feature = "mock")]
pub fn try_out(window: WebviewWindow) {
    let Ok(script) = std::env::var("LOOPTONE_TRY") else {
        return;
    };
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
        if let Err(e) = window.eval_with_callback(&script, |answer| eprintln!("TRY {answer}")) {
            eprintln!("Can't ask the page: {e}");
        }
    });
}

/// The app is on the screen again. iOS may have cut the server off while it slept.
pub fn shown_again(app: &AppHandle) {
    if let Some(wake) = app.try_state::<Wake>() {
        wake.up();
    }
}

/// What the page's player asks for (apps/ui/src/player/iosOutput.ts).
#[tauri::command]
pub fn player(page: WebviewWindow, mut message: Message) -> Result<(), String> {
    let songs = page.state::<Songs>();
    if let Command::Load { song, .. } | Command::Next { song: Some(song) } = &mut message.command {
        let mut url = songs.server.join(&song.url).map_err(|e| e.to_string())?;
        if let Some(token) = &songs.token {
            url.query_pairs_mut().append_pair("token", token);
        }
        song.url = url.into();
    }
    looptone_player::handle(message);
    Ok(())
}

/// What the page made of a song for karaoke. The body is sound, 16-bit numbers: all of the left
/// channel, then all of the right. The headers say what it is (apps/ui/src/player/iosOutput.ts).
#[tauri::command]
pub fn karaoke_sound(request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("The sound must come as bytes".into());
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
    };
    let number = |name: &str| {
        let value = header(name).and_then(|value| value.parse::<isize>().ok());
        value.ok_or_else(|| format!("No {name}"))
    };
    let id = header("song").ok_or("No song")?.to_owned();
    let from = number("from")?.unsigned_abs();
    let made = if header("kind") == Some("tape") {
        Made::Tape(Tape::new(from, sound(body)), number("shift")?)
    } else {
        Made::Piece(Piece {
            from,
            sound: sound(body),
        })
    };
    looptone_player::hear(id, made);
    Ok(())
}

fn sound(body: &[u8]) -> Sound {
    let (left, right) = body.split_at(body.len() / 4 * 2);
    [left, right].map(|channel| {
        channel
            .chunks_exact(2)
            .map(|two| i16::from_le_bytes([two[0], two[1]]))
            .collect()
    })
}
