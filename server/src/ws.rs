use axum::{
    extract::{
        Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::mpsc::unbounded_channel;

use crate::{
    db,
    error::AppError,
    state::{AppState, ConnMeta},
};

const MAX_VOICE_USERS: usize = 8;

#[derive(Deserialize)]
pub struct TokenQuery {
    token: Option<String>,
    /// "mobile" for phone clients, anything else (or nothing) = desktop
    client: Option<String>,
}

pub async fn ws_handler(
    State(st): State<AppState>,
    Query(q): Query<TokenQuery>,
    ws: WebSocketUpgrade,
) -> Result<Response, AppError> {
    let token = q.token.ok_or(AppError::Unauthorized)?;
    let uid = st
        .with_db(move |c| db::user_for_token(c, &token))
        .await?
        .ok_or(AppError::Unauthorized)?;
    let mobile = q.client.as_deref() == Some("mobile");
    Ok(ws.on_upgrade(move |socket| handle_socket(st, uid, mobile, socket)))
}

async fn handle_socket(st: AppState, uid: i64, mobile: bool, socket: WebSocket) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = unbounded_channel::<Message>();

    let (conn_id, first_conn) = {
        let mut h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
        h.next_conn += 1;
        let id = h.next_conn;
        let entry = h.conns.entry(uid).or_default();
        let first = entry.is_empty();
        entry.push((id, tx.clone()));
        h.meta.insert(
            id,
            ConnMeta {
                uid,
                idle: false,
                mobile,
            },
        );
        (id, first)
    };

    let writer = tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            if sink.send(m).await.is_err() {
                break;
            }
        }
    });

    // initial state for this client
    if let Ok((user, peers, my_channels)) = st
        .with_db(move |c| {
            Ok((
                db::user_json(c, uid)?,
                db::peers(c, uid)?,
                db::my_channel_ids(c, uid)?,
            ))
        })
        .await
    {
        let online: Vec<i64> = peers.iter().copied().filter(|p| st.is_online(*p)).collect();
        let voice: Value = {
            let h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
            let mut m = serde_json::Map::new();
            for cid in my_channels {
                if let Some(users) = h.voice.get(&cid) {
                    m.insert(cid.to_string(), json!(users));
                }
            }
            Value::Object(m)
        };
        let voice_flags: Value = {
            let h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
            let mut m = serde_json::Map::new();
            for users in voice.as_object().into_iter().flat_map(|o| o.values()) {
                for u in users
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|u| u.as_i64())
                {
                    if let Some((mu, de)) = h.voice_flags.get(&u) {
                        m.insert(u.to_string(), json!({ "muted": mu, "deafened": de }));
                    }
                }
            }
            Value::Object(m)
        };
        let presence: Vec<Value> = online.iter().map(|p| st.presence_json(*p)).collect();
        let ready = json!({
            "t": "ready", "user": user, "online": online, "presence": presence, "voice": voice,
            "voice_flags": voice_flags
        });
        let _ = tx.send(Message::Text(ready.to_string().into()));
        // first window announces "online"; a second one may change idle/mobile
        let _ = first_conn;
        st.send_to(&peers, &st.presence_json(uid));
    }

    while let Some(Ok(msg)) = stream.next().await {
        match msg {
            Message::Text(t) => {
                if let Ok(v) = serde_json::from_str::<Value>(t.as_str()) {
                    handle_client_event(&st, uid, conn_id, &tx, v).await;
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    // cleanup
    let last = {
        let mut h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
        let mut now_empty = false;
        h.meta.remove(&conn_id);
        if let Some(v) = h.conns.get_mut(&uid) {
            v.retain(|(id, _)| *id != conn_id);
            now_empty = v.is_empty();
        }
        if now_empty {
            h.conns.remove(&uid);
            h.activity.remove(&uid);
        }
        now_empty
    };
    if last {
        leave_voice(&st, uid).await;
        broadcast_presence(&st, uid).await;
    } else {
        // one of several windows closed: idle / mobile may have changed
        broadcast_presence(&st, uid).await;
    }
    writer.abort();
}

async fn broadcast_presence(st: &AppState, uid: i64) {
    if let Ok(peers) = st.with_db(move |c| db::peers(c, uid)).await {
        st.send_to(&peers, &st.presence_json(uid));
    }
}

async fn handle_client_event(
    st: &AppState,
    uid: i64,
    conn_id: u64,
    tx: &tokio::sync::mpsc::UnboundedSender<Message>,
    v: Value,
) {
    match v["t"].as_str().unwrap_or("") {
        // round-trip probe for the "ping" display
        "ping" => {
            let _ = tx.send(Message::Text(
                json!({ "t": "pong", "ts": v["ts"] }).to_string().into(),
            ));
        }
        // the app reports when the user has been away / is back
        "status" => {
            let idle = v["idle"].as_bool().unwrap_or(false);
            {
                let mut h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(m) = h.meta.get_mut(&conn_id) {
                    m.idle = idle;
                }
            }
            broadcast_presence(st, uid).await;
        }
        // the game / activity the user is playing (null clears it)
        "activity" => {
            let name = v["name"]
                .as_str()
                .map(|n| {
                    n.trim()
                        .chars()
                        .filter(|c| !c.is_control())
                        .take(64)
                        .collect::<String>()
                })
                .filter(|n| !n.is_empty());
            {
                let mut h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
                match name {
                    Some(n) => h.activity.insert(uid, n),
                    None => h.activity.remove(&uid),
                };
            }
            broadcast_presence(st, uid).await;
        }
        // Do Not Disturb: friends see a red dot (the app itself silences message sounds)
        "dnd" => {
            let on = v["on"].as_bool().unwrap_or(false);
            {
                let mut h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
                if on {
                    h.dnd.insert(uid);
                } else {
                    h.dnd.remove(&uid);
                }
            }
            broadcast_presence(st, uid).await;
        }
        // mic muted / deafened state, shown to everyone in the same call
        "voice_flags" => {
            let flags = (
                v["muted"].as_bool().unwrap_or(false),
                v["deafened"].as_bool().unwrap_or(false),
            );
            let cid = {
                let mut h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
                let cid = h.user_voice.get(&uid).copied();
                if cid.is_some() {
                    h.voice_flags.insert(uid, flags);
                }
                cid
            };
            if let Some(cid) = cid {
                broadcast_voice_state(st, cid).await;
            }
        }
        "typing" => {
            if let Some(cid) = v["channel_id"].as_i64() {
                let members = st
                    .with_db(move |c| {
                        if db::can_access(c, cid, uid)? {
                            db::channel_member_ids(c, cid)
                        } else {
                            Ok(vec![])
                        }
                    })
                    .await
                    .unwrap_or_default();
                let others: Vec<i64> = members.into_iter().filter(|m| *m != uid).collect();
                st.send_to(
                    &others,
                    &json!({ "t": "typing", "channel_id": cid, "user_id": uid }),
                );
            }
        }
        "voice_join" => {
            if let Some(cid) = v["channel_id"].as_i64() {
                let ok = st
                    .with_db(move |c| {
                        Ok(match db::channel_info(c, cid)? {
                            // server voice channels, and calls inside DMs / group chats
                            Some((_, kind))
                                if matches!(kind.as_str(), "voice" | "dm" | "group") =>
                            {
                                db::can_access(c, cid, uid)?
                            }
                            _ => false,
                        })
                    })
                    .await
                    .unwrap_or(false);
                if !ok {
                    return;
                }
                let current = st
                    .hub
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .user_voice
                    .get(&uid)
                    .copied();
                if current == Some(cid) {
                    broadcast_voice_state(st, cid).await;
                    return;
                }
                leave_voice(st, uid).await;
                let joined = {
                    let mut h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
                    let room = h.voice.entry(cid).or_default();
                    if room.len() >= MAX_VOICE_USERS {
                        false
                    } else {
                        room.push(uid);
                        h.user_voice.insert(uid, cid);
                        true
                    }
                };
                if joined {
                    broadcast_voice_state(st, cid).await;
                    ring_if_new_call(st, cid, uid).await;
                } else {
                    st.send_to(
                        &[uid],
                        &json!({ "t": "voice_error", "message": "voice channel is full" }),
                    );
                }
            }
        }
        "voice_leave" => leave_voice(st, uid).await,
        "voice_signal" => {
            if let Some(to) = v["to"].as_i64() {
                let allowed = {
                    let h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
                    match (h.user_voice.get(&uid), h.user_voice.get(&to)) {
                        (Some(a), Some(b)) => a == b && to != uid,
                        _ => false,
                    }
                };
                if allowed {
                    st.send_to(
                        &[to],
                        &json!({ "t": "voice_signal", "from": uid, "data": v["data"] }),
                    );
                }
            }
        }
        _ => {}
    }
}

pub async fn leave_voice(st: &AppState, uid: i64) {
    let left = {
        let mut h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
        let ch = h.user_voice.remove(&uid);
        h.voice_flags.remove(&uid);
        if let Some(cid) = ch
            && let Some(room) = h.voice.get_mut(&cid)
        {
            room.retain(|u| *u != uid);
            if room.is_empty() {
                h.voice.remove(&cid);
            }
        }
        ch
    };
    if let Some(cid) = left {
        broadcast_voice_state(st, cid).await;
    }
}

async fn broadcast_voice_state(st: &AppState, cid: i64) {
    let (users, flags) = {
        let h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
        let users = h.voice.get(&cid).cloned().unwrap_or_default();
        let mut flags = serde_json::Map::new();
        for u in &users {
            if let Some((mu, de)) = h.voice_flags.get(u) {
                flags.insert(u.to_string(), json!({ "muted": mu, "deafened": de }));
            }
        }
        (users, Value::Object(flags))
    };
    let members = st
        .with_db(move |c| db::channel_member_ids(c, cid))
        .await
        .unwrap_or_default();
    st.send_to(
        &members,
        &json!({ "t": "voice_state", "channel_id": cid, "users": users, "flags": flags }),
    );
}

/// When the first person joins a call in a DM or group chat, ring everyone else in it.
async fn ring_if_new_call(st: &AppState, cid: i64, caller: i64) {
    let alone = st
        .hub
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .voice
        .get(&cid)
        .is_some_and(|r| r.len() == 1);
    if !alone {
        return;
    }
    let others = st
        .with_db(move |c| {
            Ok(match db::channel_info(c, cid)? {
                Some((None, kind)) if kind == "dm" || kind == "group" => {
                    let mut ids = db::channel_member_ids(c, cid)?;
                    // never ring someone who blocked the caller (or was blocked by them)
                    ids.retain(|u| !db::blocked_either(c, caller, *u).unwrap_or(false));
                    ids
                }
                _ => vec![],
            })
        })
        .await
        .unwrap_or_default();
    let others: Vec<i64> = others.into_iter().filter(|u| *u != caller).collect();
    st.send_to(
        &others,
        &json!({ "t": "call_ring", "channel_id": cid, "from": caller }),
    );
}
