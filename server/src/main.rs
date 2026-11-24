use std::{net::SocketAddr, path::PathBuf};

use discord_lite_server::{AppState, router};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt().init();

    let bind: SocketAddr = std::env::var("DL_BIND")
        .unwrap_or_else(|_| "0.0.0.0:8080".into())
        .parse()
        .expect("DL_BIND must look like 0.0.0.0:8080");
    let data = PathBuf::from(std::env::var("DL_DATA").unwrap_or_else(|_| "./data".into()));
    std::fs::create_dir_all(&data).expect("cannot create data dir");

    let state = AppState::new(Some(&data.join("discord-lite.db")), data.join("uploads"))
        .expect("cannot initialise state");
    let listener = tokio::net::TcpListener::bind(bind)
        .await
        .expect("cannot bind");
    tracing::info!(
        "discord-lite server listening on {bind}, data in {}",
        data.display()
    );
    axum::serve(
        listener,
        router(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .expect("server error");
}
