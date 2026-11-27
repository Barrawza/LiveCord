//! LiveCord desktop shell. All chat logic lives in the web frontend and the self-hosted server;
//! this crate hosts the WebView2 window and performs signed self-updates from the server the user
//! is signed in to.

mod games;

use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Url, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

/// Closing the window hides it to the tray instead of quitting (switchable in Settings).
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);

#[derive(Serialize, Deserialize)]
struct ShellFile {
    close_to_tray: bool,
}

fn shell_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("shell.json"))
}

fn load_shell_file(app: &AppHandle) {
    let saved = shell_file(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<ShellFile>(&t).ok());
    if let Some(f) = saved {
        CLOSE_TO_TRAY.store(f.close_to_tray, Ordering::Relaxed);
    }
}

fn save_shell_file(app: &AppHandle) {
    if let Some(path) = shell_file(app) {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let file = ShellFile {
            close_to_tray: CLOSE_TO_TRAY.load(Ordering::Relaxed),
        };
        if let Ok(text) = serde_json::to_string(&file) {
            let _ = std::fs::write(path, text);
        }
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[derive(Serialize)]
struct ShellSettings {
    autostart: bool,
    #[serde(rename = "closeToTray")]
    close_to_tray: bool,
}

#[tauri::command]
fn get_shell_settings(app: AppHandle) -> ShellSettings {
    ShellSettings {
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        close_to_tray: CLOSE_TO_TRAY.load(Ordering::Relaxed),
    }
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    let manager = app.autolaunch();
    if enabled {
        manager.enable().map_err(|e| e.to_string())
    } else {
        manager.disable().map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn set_close_to_tray(app: AppHandle, enabled: bool) {
    CLOSE_TO_TRAY.store(enabled, Ordering::Relaxed);
    save_shell_file(&app);
}

/// Really close LiveCord (the window's close button only hides it to the tray).
#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// The name of a recognised game running on this PC, if any.
#[tauri::command]
async fn detect_game() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| games::detect().map(str::to_string))
        .await
        .ok()
        .flatten()
}

/// Opens a web link in the default browser. Only http(s) links are accepted.
#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Err("only web links can be opened".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    current: String,
    notes: Option<String>,
}

/// `<server>/updates/latest.json?base=<server>`: the server fills `base` into the download link,
/// so the feed keeps working when the public address (for example a tunnel URL) changes.
fn feed_url(base_url: &str) -> Result<Url, String> {
    let base = base_url.trim().trim_end_matches('/');
    let mut url = Url::parse(&format!("{base}/updates/latest.json"))
        .map_err(|_| "The server address is not valid.".to_string())?;
    url.query_pairs_mut().append_pair("base", base);
    Ok(url)
}

/// GitHub Releases feed, only when the app was built by the release workflow
/// (it sets LIVECORD_UPDATE_REPO=owner/repo at compile time; local builds have none).
fn github_feed() -> Option<Url> {
    let repo = option_env!("LIVECORD_UPDATE_REPO")?.trim();
    if repo.is_empty() {
        return None;
    }
    Url::parse(&format!(
        "https://github.com/{repo}/releases/latest/download/latest.json"
    ))
    .ok()
}

/// Compare dotted versions numerically (`0.10.0` > `0.9.0`); anything non-numeric counts as 0.
fn version_key(v: &str) -> Vec<u64> {
    v.trim_start_matches('v')
        .split(['.', '-', '+'])
        .take(3)
        .map(|p| p.parse().unwrap_or(0))
        .collect()
}

async fn check_feed(
    app: &AppHandle,
    url: Url,
) -> Result<Option<tauri_plugin_updater::Update>, String> {
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
}

/// Asks the LiveCord server's own feed and (when built by the release workflow) the GitHub
/// release feed, and returns the newest signed installer either of them offers.
async fn find_update(
    app: &AppHandle,
    base_url: &str,
) -> Result<Option<tauri_plugin_updater::Update>, String> {
    let mut feeds: Vec<Url> = Vec::new();
    let mut first_error: Option<String> = None;
    match feed_url(base_url) {
        Ok(url) if url.scheme() == "https" => feeds.push(url),
        Ok(_) => {
            first_error = Some(
                "Updates need an https:// server address (for example a Cloudflare tunnel).".into(),
            )
        }
        Err(e) => first_error = Some(e),
    }
    feeds.extend(github_feed());

    let mut best: Option<tauri_plugin_updater::Update> = None;
    let mut answered = false;
    for url in feeds {
        match check_feed(app, url).await {
            Ok(found) => {
                answered = true;
                if let Some(u) = found {
                    let newer = match &best {
                        Some(b) => version_key(&u.version) > version_key(&b.version),
                        None => true,
                    };
                    if newer {
                        best = Some(u);
                    }
                }
            }
            Err(e) => {
                first_error.get_or_insert(e);
            }
        }
    }
    match (best, answered, first_error) {
        (Some(u), _, _) => Ok(Some(u)),
        (None, true, _) => Ok(None),
        (None, false, Some(e)) => Err(e),
        (None, false, None) => Err("No update feed is configured.".into()),
    }
}

/// Is a newer signed installer published on the server? `None` when this version is current.
#[tauri::command]
async fn check_update(app: AppHandle, base_url: String) -> Result<Option<UpdateInfo>, String> {
    Ok(find_update(&app, &base_url).await?.map(|u| UpdateInfo {
        version: u.version.clone(),
        current: u.current_version.clone(),
        notes: u.body.clone(),
    }))
}

/// Download the update, verify its signature against the key built into this app, install it and
/// restart. On Windows the app exits as soon as the installer starts.
#[tauri::command]
async fn install_update(app: AppHandle, base_url: String) -> Result<(), String> {
    let update = find_update(&app, &base_url)
        .await?
        .ok_or_else(|| "You already have the latest version.".to_string())?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    app.restart();
}

pub fn run() {
    tauri::Builder::default()
        // a second launch (shortcut, autostart) just brings the running window back
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .setup(|app| {
            let handle = app.handle().clone();
            load_shell_file(&handle);

            let open = MenuItem::with_id(app, "open", "Open LiveCord", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit LiveCord", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("LiveCord")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            // started by Windows at login: stay in the tray instead of popping up
            if !std::env::args().any(|a| a == "--hidden") {
                show_main(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && CLOSE_TO_TRAY.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            check_update,
            install_update,
            get_shell_settings,
            set_autostart,
            set_close_to_tray,
            quit_app,
            detect_game,
            open_external
        ])
        .run(tauri::generate_context!())
        .expect("error while running LiveCord");
}

#[cfg(test)]
mod tests {
    use super::{feed_url, version_key};

    #[test]
    fn versions_compare_numerically() {
        assert!(version_key("0.10.0") > version_key("0.9.9"));
        assert!(version_key("v1.0.0") > version_key("0.99.0"));
        assert_eq!(version_key("0.4.0"), version_key("v0.4.0"));
    }

    #[test]
    fn feed_url_carries_the_server_base() {
        let u = feed_url(" https://example.trycloudflare.com/ ").unwrap();
        assert_eq!(u.path(), "/updates/latest.json");
        assert_eq!(
            u.query_pairs()
                .find(|(k, _)| k == "base")
                .map(|(_, v)| v.into_owned()),
            Some("https://example.trycloudflare.com".to_string())
        );
    }

    /// The updater plugin reads this section when the app starts; a bad one would stop it launching.
    #[test]
    fn updater_section_of_tauri_conf_parses() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let cfg: tauri_plugin_updater::Config =
            serde_json::from_value(conf["plugins"]["updater"].clone()).expect("plugins.updater");
        assert!(!cfg.pubkey.is_empty());
        assert_eq!(conf["bundle"]["createUpdaterArtifacts"], true);
    }

    #[test]
    fn feed_url_rejects_garbage() {
        assert!(feed_url("not a url").is_err());
    }
}
