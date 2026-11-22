/// Starts the Tauri application. All chat logic lives in the web frontend and the
/// self-hosted server; the Rust shell only hosts the WebView2 window.
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Discord Lite");
}
