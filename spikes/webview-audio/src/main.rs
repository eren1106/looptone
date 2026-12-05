use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use wry::WebViewBuilder;
#[cfg(windows)]
use wry::WebViewBuilderExtWindows;

fn main() -> wry::Result<()> {
    let url = std::env::args().nth(1).expect("usage: webview-audio <url>");
    let event_loop = EventLoopBuilder::<String>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let window = WindowBuilder::new()
        .with_title("Looptone webview spike")
        .build(&event_loop)
        .expect("window");
    let builder = WebViewBuilder::new().with_url(url);
    // The spike has no user click, so allow play() without one. The real app plays after a click.
    #[cfg(windows)]
    let builder = builder.with_additional_browser_args("--autoplay-policy=no-user-gesture-required");
    let _webview = builder
        .with_ipc_handler(move |req| {
            let _ = proxy.send_event(req.body().clone());
        })
        .build(&window)?;

    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(message) => {
                println!("{message}");
                if message == "DONE" {
                    *flow = ControlFlow::Exit;
                }
            }
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
            _ => {}
        }
    });
}
