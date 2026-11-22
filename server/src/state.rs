use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use axum::extract::ws::Message;
use rusqlite::Connection;
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedSender;

use crate::{db, error::AppError};

#[derive(Default)]
pub struct Hub {
    /// user id -> live websocket connections (connection id, sender)
    pub conns: HashMap<i64, Vec<(u64, UnboundedSender<Message>)>>,
    /// voice channel id -> users currently in it
    pub voice: HashMap<i64, Vec<i64>>,
    /// user id -> voice channel they are in
    pub user_voice: HashMap<i64, i64>,
    pub next_conn: u64,
}

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    pub hub: Arc<Mutex<Hub>>,
    pub upload_dir: Arc<PathBuf>,
}

impl AppState {
    pub fn new(db_path: Option<&Path>, upload_dir: PathBuf) -> Result<Self, AppError> {
        std::fs::create_dir_all(&upload_dir)?;
        let conn = match db_path {
            Some(p) => Connection::open(p)?,
            None => Connection::open_in_memory()?,
        };
        db::init(&conn)?;
        Ok(Self {
            db: Arc::new(Mutex::new(conn)),
            hub: Arc::new(Mutex::new(Hub::default())),
            upload_dir: Arc::new(upload_dir),
        })
    }

    /// Run a blocking database closure off the async runtime.
    pub async fn with_db<T, F>(&self, f: F) -> Result<T, AppError>
    where
        F: FnOnce(&Connection) -> Result<T, AppError> + Send + 'static,
        T: Send + 'static,
    {
        let db = self.db.clone();
        tokio::task::spawn_blocking(move || {
            let guard = db
                .lock()
                .map_err(|_| AppError::Internal("db lock poisoned".into()))?;
            f(&guard)
        })
        .await
        .map_err(|_| AppError::Internal("task failed".into()))?
    }

    /// Send a JSON event to every live connection of the given users.
    pub fn send_to(&self, user_ids: &[i64], event: &Value) {
        let text = event.to_string();
        let hub = match self.hub.lock() {
            Ok(h) => h,
            Err(_) => return,
        };
        for uid in user_ids {
            if let Some(conns) = hub.conns.get(uid) {
                for (_, tx) in conns {
                    let _ = tx.send(Message::Text(text.clone().into()));
                }
            }
        }
    }

    /// Tell `uid` which of `others` are online, and tell the online `others` that `uid` is online.
    /// Called when two users start sharing a guild or chat, because presence is otherwise only
    /// announced when a socket connects.
    pub fn introduce_presence(&self, uid: i64, others: &[i64]) {
        let me_online = self.is_online(uid);
        for &o in others.iter().filter(|o| **o != uid) {
            if self.is_online(o) {
                self.send_to(
                    &[uid],
                    &json!({ "t": "presence", "user_id": o, "online": true }),
                );
            }
            if me_online {
                self.send_to(
                    &[o],
                    &json!({ "t": "presence", "user_id": uid, "online": true }),
                );
            }
        }
    }

    pub fn is_online(&self, uid: i64) -> bool {
        self.hub
            .lock()
            .map(|h| h.conns.get(&uid).is_some_and(|v| !v.is_empty()))
            .unwrap_or(false)
    }
}
