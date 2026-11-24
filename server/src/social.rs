//! Profiles, friends, blocking, reports, message search and password change.

use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    db,
    error::{AppError, Res},
    routes::{AuthUser, hash_password, verify_password},
    state::AppState,
};

const MAX_NICKNAME: usize = 32;
const MAX_BIO: usize = 300;
const MAX_CONNECTIONS: usize = 8;

fn no_control(s: &str) -> bool {
    !s.chars().any(|c| c.is_control())
}

// ---------- profile ----------

#[derive(Deserialize)]
pub struct ProfileBody {
    #[serde(default)]
    nickname: String,
    #[serde(default)]
    bio: String,
    #[serde(default)]
    connections: Vec<Connection>,
}

#[derive(Deserialize)]
struct Connection {
    kind: String,
    value: String,
}

pub async fn get_profile(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(target): Path<i64>,
) -> Res<Json<Value>> {
    let viewer = auth.id;
    Ok(Json(
        st.with_db(move |c| db::profile_json(c, viewer, target))
            .await?,
    ))
}

pub async fn put_profile(
    State(st): State<AppState>,
    auth: AuthUser,
    Json(body): Json<ProfileBody>,
) -> Res<Json<Value>> {
    let nickname = body.nickname.trim().to_string();
    if nickname.chars().count() > MAX_NICKNAME || !no_control(&nickname) {
        return Err(AppError::BadRequest(format!(
            "nickname can be at most {MAX_NICKNAME} characters"
        )));
    }
    let bio = body.bio.trim().to_string();
    if bio.chars().count() > MAX_BIO || bio.chars().any(|c| c.is_control() && c != '\n') {
        return Err(AppError::BadRequest(format!(
            "description can be at most {MAX_BIO} characters"
        )));
    }
    if body.connections.len() > MAX_CONNECTIONS {
        return Err(AppError::BadRequest(format!(
            "at most {MAX_CONNECTIONS} connections"
        )));
    }
    let mut conns = Vec::new();
    for c in body.connections {
        let kind = c.kind.trim().to_lowercase();
        let value = c.value.trim().to_string();
        if !db::CONNECTION_KINDS.contains(&kind.as_str()) {
            return Err(AppError::BadRequest("unknown connection type".into()));
        }
        if value.is_empty()
            || value.chars().count() > 100
            || !no_control(&value)
            || value.contains(char::is_whitespace)
        {
            return Err(AppError::BadRequest(
                "a connection must be 1-100 characters without spaces".into(),
            ));
        }
        if kind == "website" && !value.starts_with("https://") {
            return Err(AppError::BadRequest(
                "websites must start with https://".into(),
            ));
        }
        conns.push(json!({ "kind": kind, "value": value }));
    }
    let uid = auth.id;
    let conns = Value::Array(conns);
    st.with_db(move |c| {
        db::update_profile(
            c,
            uid,
            (!nickname.is_empty()).then_some(nickname.as_str()),
            (!bio.is_empty()).then_some(bio.as_str()),
            &conns,
        )
    })
    .await?;
    let user = crate::routes::announce_user_update(&st, uid).await?;
    Ok(Json(user))
}

// ---------- password ----------

#[derive(Deserialize)]
pub struct PasswordBody {
    current_password: String,
    new_password: String,
}

pub async fn change_password(
    State(st): State<AppState>,
    auth: AuthUser,
    Json(body): Json<PasswordBody>,
) -> Res<Json<Value>> {
    if body.new_password.chars().count() < 8 || body.new_password.len() > 256 {
        return Err(AppError::BadRequest(
            "new password must be 8-256 characters".into(),
        ));
    }
    let uid = auth.id;
    let hash = st.with_db(move |c| db::password_hash(c, uid)).await?;
    if !verify_password(body.current_password, hash).await {
        return Err(AppError::BadRequest("current password is wrong".into()));
    }
    let new_hash = hash_password(body.new_password).await?;
    let keep = auth.token.clone();
    st.with_db(move |c| db::set_password(c, uid, &new_hash, Some(&keep)))
        .await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- friends ----------

pub async fn list_friends(State(st): State<AppState>, auth: AuthUser) -> Res<Json<Value>> {
    let uid = auth.id;
    Ok(Json(
        st.with_db(move |c| {
            Ok(json!({
                "friends": db::users_json(c, &db::friend_ids(c, uid)?)?,
                "incoming": db::users_json(c, &db::pending_ids(c, uid, true)?)?,
                "outgoing": db::users_json(c, &db::pending_ids(c, uid, false)?)?,
            }))
        })
        .await?,
    ))
}

#[derive(Deserialize)]
pub struct FriendBody {
    user_id: i64,
}

/// Tell both people the state of their relationship changed (each sees it from their own side).
fn announce_friendship(st: &AppState, a: i64, b: i64, state_for_a: &str, state_for_b: &str) {
    st.send_to(
        &[a],
        &json!({ "t": "friend_update", "user_id": b, "friendship": state_for_a }),
    );
    st.send_to(
        &[b],
        &json!({ "t": "friend_update", "user_id": a, "friendship": state_for_b }),
    );
}

pub async fn request_friend(
    State(st): State<AppState>,
    auth: AuthUser,
    Json(body): Json<FriendBody>,
) -> Res<Json<Value>> {
    let (me, other) = (auth.id, body.user_id);
    if me == other {
        return Err(AppError::BadRequest("you cannot add yourself".into()));
    }
    let state = st
        .with_db(move |c| {
            if !db::user_exists(c, other)? {
                return Err(AppError::NotFound);
            }
            if db::blocked_either(c, me, other)? {
                return Err(AppError::BadRequest("you cannot add this user".into()));
            }
            db::request_friend(c, me, other)
        })
        .await?;
    let theirs = match state {
        "pending_out" => "pending_in",
        s => s,
    };
    announce_friendship(&st, me, other, state, theirs);
    if state == "friends" {
        st.introduce_presence(me, &[other]);
    }
    Ok(Json(json!({ "friendship": state })))
}

pub async fn accept_friend(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(other): Path<i64>,
) -> Res<Json<Value>> {
    let me = auth.id;
    let state = st.with_db(move |c| db::accept_friend(c, me, other)).await?;
    announce_friendship(&st, me, other, state, state);
    st.introduce_presence(me, &[other]);
    Ok(Json(json!({ "friendship": state })))
}

pub async fn remove_friend(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(other): Path<i64>,
) -> Res<Json<Value>> {
    let me = auth.id;
    st.with_db(move |c| db::remove_friend(c, me, other)).await?;
    announce_friendship(&st, me, other, "none", "none");
    Ok(Json(json!({ "friendship": "none" })))
}

// ---------- blocks & reports ----------

pub async fn list_blocks(State(st): State<AppState>, auth: AuthUser) -> Res<Json<Value>> {
    let uid = auth.id;
    Ok(Json(json!(
        st.with_db(move |c| db::blocked_ids(c, uid)).await?
    )))
}

async fn set_block(st: AppState, me: i64, other: i64, on: bool) -> Res<Json<Value>> {
    if me == other {
        return Err(AppError::BadRequest("you cannot block yourself".into()));
    }
    st.with_db(move |c| {
        if !db::user_exists(c, other)? {
            return Err(AppError::NotFound);
        }
        db::set_block(c, me, other, on)
    })
    .await?;
    if on {
        announce_friendship(&st, me, other, "none", "none");
    }
    Ok(Json(json!({ "blocked": on })))
}

pub async fn block(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(other): Path<i64>,
) -> Res<Json<Value>> {
    set_block(st, auth.id, other, true).await
}

pub async fn unblock(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(other): Path<i64>,
) -> Res<Json<Value>> {
    set_block(st, auth.id, other, false).await
}

#[derive(Deserialize)]
pub struct ReportBody {
    user_id: i64,
    message_id: Option<i64>,
    #[serde(default)]
    reason: String,
}

pub async fn report(
    State(st): State<AppState>,
    auth: AuthUser,
    Json(body): Json<ReportBody>,
) -> Res<Json<Value>> {
    let reason = body.reason.trim().to_string();
    if reason.is_empty() || reason.chars().count() > 500 {
        return Err(AppError::BadRequest(
            "describe the problem in 1-500 characters".into(),
        ));
    }
    let (me, target, mid) = (auth.id, body.user_id, body.message_id);
    if me == target {
        return Err(AppError::BadRequest("you cannot report yourself".into()));
    }
    st.with_db(move |c| {
        if !db::user_exists(c, target)? {
            return Err(AppError::NotFound);
        }
        db::insert_report(c, me, target, mid, &reason)
    })
    .await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- message search ----------

#[derive(Deserialize)]
pub struct SearchQuery {
    q: String,
    limit: Option<i64>,
}

pub async fn search_messages(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(cid): Path<i64>,
    Query(q): Query<SearchQuery>,
) -> Res<Json<Value>> {
    let text = q.q.trim().to_string();
    if text.is_empty() || text.chars().count() > 100 {
        return Err(AppError::BadRequest("search for 1-100 characters".into()));
    }
    let limit = q.limit.unwrap_or(25).clamp(1, 50);
    let uid = auth.id;
    let found = st
        .with_db(move |c| {
            if !db::can_access(c, cid, uid)? {
                return Err(AppError::Forbidden);
            }
            db::search_messages(c, cid, &text, limit)
        })
        .await?;
    Ok(Json(Value::Array(found)))
}
