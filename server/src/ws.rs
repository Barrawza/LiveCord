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

use crate::{db, error::AppError, state::AppState};

const MAX_VOICE_USERS: usize = 8;

#[derive(Deserialize)]
pub struct TokenQuery {
    token: Option<String>,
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
    Ok(ws.on_upgrade(move |socket| handle_socket(st, uid, socket)))
}

async fn handle_socket(st: AppState, uid: i64, socket: WebSocket) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = unbounded_channel::<Message>();

    let (conn_id, first_conn) = {
        let mut h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
        h.next_conn += 1;
        let id = h.next_conn;
        let entry = h.conns.entry(uid).or_default();
        let first = entry.is_empty();
        entry.push((id, tx.clone()));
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
        let ready = json!({ "t": "ready", "user": user, "online": online, "voice": voice });
        let _ = tx.send(Message::Text(ready.to_string().into()));
        if first_conn {
            st.send_to(
                &peers,
                &json!({ "t": "presence", "user_id": uid, "online": true }),
            );
        }
    }

    while let Some(Ok(msg)) = stream.next().await {
        match msg {
            Message::Text(t) => {
                if let Ok(v) = serde_json::from_str::<Value>(t.as_str()) {
                    handle_client_event(&st, uid, v).await;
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
        if let Some(v) = h.conns.get_mut(&uid) {
            v.retain(|(id, _)| *id != conn_id);
            now_empty = v.is_empty();
        }
        if now_empty {
            h.conns.remove(&uid);
        }
        now_empty
    };
    if last {
        leave_voice(&st, uid).await;
        if let Ok(peers) = st.with_db(move |c| db::peers(c, uid)).await {
            st.send_to(
                &peers,
                &json!({ "t": "presence", "user_id": uid, "online": false }),
            );
        }
    }
    writer.abort();
}

async fn handle_client_event(st: &AppState, uid: i64, v: Value) {
    match v["t"].as_str().unwrap_or("") {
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

async fn leave_voice(st: &AppState, uid: i64) {
    let left = {
        let mut h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
        let ch = h.user_voice.remove(&uid);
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
    let users = st
        .hub
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .voice
        .get(&cid)
        .cloned()
        .unwrap_or_default();
    let members = st
        .with_db(move |c| db::channel_member_ids(c, cid))
        .await
        .unwrap_or_default();
    st.send_to(
        &members,
        &json!({ "t": "voice_state", "channel_id": cid, "users": users }),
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
                    db::channel_member_ids(c, cid)?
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
