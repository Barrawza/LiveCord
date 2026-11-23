//! Discord Lite desktop shell. All chat logic lives in the web frontend and the self-hosted server;
//! this crate hosts the WebView2 window and performs signed self-updates from the server the user
//! is signed in to.

use serde::Serialize;
use tauri::{AppHandle, Url};
use tauri_plugin_updater::UpdaterExt;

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

async fn find_update(
    app: &AppHandle,
    base_url: &str,
) -> Result<Option<tauri_plugin_updater::Update>, String> {
    let url = feed_url(base_url)?;
    if url.scheme() != "https" {
        return Err(
            "Updates need an https:// server address (for example a Cloudflare tunnel).".into(),
        );
    }
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![check_update, install_update])
        .run(tauri::generate_context!())
        .expect("error while running Discord Lite");
}

#[cfg(test)]
mod tests {
    use super::feed_url;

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
