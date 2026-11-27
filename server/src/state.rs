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
    /// connection id -> what we know about that connection
    pub meta: HashMap<u64, ConnMeta>,
    /// user id -> the game / activity they announced (shown next to their name)
    pub activity: HashMap<i64, String>,
    /// users who turned on Do Not Disturb (shown to friends as a red dot)
    pub dnd: std::collections::HashSet<i64>,
    /// user id -> (muted, deafened) while they are in a call
    pub voice_flags: HashMap<i64, (bool, bool)>,
}

#[derive(Clone, Copy)]
pub struct ConnMeta {
    pub uid: i64,
    pub idle: bool,
    pub mobile: bool,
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
                self.send_to(&[uid], &self.presence_json(o));
            }
            if me_online {
                self.send_to(&[o], &self.presence_json(uid));
            }
        }
    }

    /// Everything others see about a user: online, idle (every open window idle), on mobile
    /// (any open connection is a phone) and what they are playing.
    pub fn presence_json(&self, uid: i64) -> Value {
        let h = self.hub.lock().unwrap_or_else(|e| e.into_inner());
        let conns: Vec<&ConnMeta> = h
            .conns
            .get(&uid)
            .map(|v| v.iter().filter_map(|(id, _)| h.meta.get(id)).collect())
            .unwrap_or_default();
        let online = h.conns.get(&uid).is_some_and(|v| !v.is_empty());
        json!({
            "t": "presence",
            "user_id": uid,
            "online": online,
            "idle": online && !conns.is_empty() && conns.iter().all(|m| m.idle),
            "mobile": conns.iter().any(|m| m.mobile),
            "dnd": online && h.dnd.contains(&uid),
            "activity": if online { h.activity.get(&uid).cloned() } else { None },
        })
    }

    pub fn is_online(&self, uid: i64) -> bool {
        self.hub
            .lock()
            .map(|h| h.conns.get(&uid).is_some_and(|v| !v.is_empty()))
            .unwrap_or(false)
    }
}
