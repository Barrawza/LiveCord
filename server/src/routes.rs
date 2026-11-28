use argon2::{
    Argon2,
    password_hash::{PasswordHasher, PasswordVerifier},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, FromRequestParts, Multipart, Path, Query, State},
    http::{HeaderValue, header, request::Parts},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use tower_http::cors::CorsLayer;
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, Res},
    social,
    state::AppState,
    ws,
};

pub const MAX_UPLOAD_BYTES: usize = 25 * 1024 * 1024;
pub const MAX_AVATAR_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_VIDEO_BYTES: usize = 250 * 1024 * 1024;
const INLINE_VIDEO_MIME: [&str; 2] = ["video/mp4", "video/webm"];
const SAFE_INLINE_MIME: [&str; 5] = [
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/bmp",
];

pub fn router(state: AppState) -> Router {
    let admin = crate::admin::routes(state.clone());
    Router::new()
        .route("/api/health", get(health))
        .route("/api/register", post(register))
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route("/api/me", get(me))
        .route(
            "/api/me/avatar",
            post(set_avatar)
                .delete(delete_avatar)
                .layer(DefaultBodyLimit::max(MAX_AVATAR_BYTES + 64 * 1024)),
        )
        .route("/api/users/{id}/avatar", get(get_avatar))
        .route("/api/me/profile", axum::routing::put(social::put_profile))
        .route("/api/me/password", post(social::change_password))
        .route("/api/users/{id}/profile", get(social::get_profile))
        .route(
            "/api/friends",
            get(social::list_friends).post(social::request_friend),
        )
        .route("/api/friends/{id}/accept", post(social::accept_friend))
        .route(
            "/api/friends/{id}",
            axum::routing::delete(social::remove_friend),
        )
        .route("/api/blocks", get(social::list_blocks))
        .route(
            "/api/blocks/{id}",
            axum::routing::put(social::block).delete(social::unblock),
        )
        .route("/api/reports", post(social::report))
        .route("/api/channels/{id}/search", get(social::search_messages))
        .route("/api/config", get(config))
        .route("/updates/{file}", get(update_file))
        .route("/api/users/search", get(search_users))
        .route("/api/guilds", get(list_guilds).post(create_guild))
        .route("/api/guilds/join", post(join_guild))
        .route("/api/guilds/{id}", get(guild_detail))
        .route("/api/guilds/{id}/channels", post(create_channel))
        .route("/api/guilds/{id}/invite", post(create_invite))
        .route("/api/dms", get(list_dms).post(create_dm))
        .route("/api/channels/{id}/members", post(add_group_members))
        .route(
            "/api/channels/{id}/members/{uid}",
            axum::routing::delete(remove_group_member),
        )
        .route("/api/channels/{id}/pins", get(list_pins))
        .route(
            "/api/channels/{id}/pins/{mid}",
            axum::routing::put(pin_message).delete(unpin_message),
        )
        .route(
            "/api/channels/{id}/messages",
            get(list_messages).post(post_message),
        )
        .route(
            "/api/upload",
            post(upload).layer(DefaultBodyLimit::max(MAX_VIDEO_BYTES + 64 * 1024)),
        )
        .route("/api/files/{id}", get(download))
        .route("/ws", get(ws::ws_handler))
        .layer(CorsLayer::permissive())
        .with_state(state)
        // the admin page is merged after the CORS layer on purpose: other websites get no access
        .merge(admin)
}

// ---------- auth extractor ----------

pub struct AuthUser {
    pub id: i64,
    pub token: String,
}

pub fn token_from_parts(parts: &Parts) -> Option<String> {
    if let Some(h) = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        && let Some(t) = h.strip_prefix("Bearer ")
    {
        return Some(t.trim().to_string());
    }
    parts.uri.query().and_then(|q| {
        q.split('&')
            .find_map(|kv| kv.strip_prefix("token=").map(|t| t.to_string()))
    })
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = token_from_parts(parts).ok_or(AppError::Unauthorized)?;
        let t = token.clone();
        let id = state
            .with_db(move |c| db::user_for_token(c, &t))
            .await?
            .ok_or(AppError::Unauthorized)?;
        Ok(AuthUser { id, token })
    }
}

// ---------- validation ----------

fn valid_username(u: &str) -> bool {
    (3..=32).contains(&u.chars().count())
        && u.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn clean_name(raw: &str, what: &str) -> Res<String> {
    let n = raw.trim();
    if n.is_empty() || n.chars().count() > 100 || n.chars().any(|c| c.is_control()) {
        return Err(AppError::BadRequest(format!("invalid {what} name")));
    }
    Ok(n.to_string())
}

fn new_token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

pub(crate) async fn hash_password(pw: String) -> Res<String> {
    tokio::task::spawn_blocking(move || {
        Argon2::default()
            .hash_password(pw.as_bytes())
            .map(|h| h.to_string())
            .map_err(|_| AppError::Internal("hashing failed".into()))
    })
    .await
    .map_err(|_| AppError::Internal("task failed".into()))?
}

pub(crate) async fn verify_password(pw: String, hash: String) -> bool {
    tokio::task::spawn_blocking(move || {
        Argon2::default()
            .verify_password(pw.as_bytes(), hash.as_str())
            .is_ok()
    })
    .await
    .unwrap_or(false)
}

// ---------- handlers: auth ----------

async fn health() -> Json<Value> {
    Json(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct Credentials {
    username: String,
    password: String,
}

async fn register(State(st): State<AppState>, Json(body): Json<Credentials>) -> Res<Json<Value>> {
    let username = body.username.trim().to_string();
    if !valid_username(&username) {
        return Err(AppError::BadRequest(
            "username must be 3-32 characters: letters, digits, _ or -".into(),
        ));
    }
    if body.password.chars().count() < 8 || body.password.len() > 256 {
        return Err(AppError::BadRequest(
            "password must be 8-256 characters".into(),
        ));
    }
    let hash = hash_password(body.password).await?;
    let token = new_token();
    let t = token.clone();
    let user = st
        .with_db(move |c| {
            let id = db::create_user(c, &username, &hash)?;
            db::create_session(c, &t, id)?;
            db::user_json(c, id)
        })
        .await?;
    Ok(Json(json!({ "token": token, "user": user })))
}

async fn login(State(st): State<AppState>, Json(body): Json<Credentials>) -> Res<Json<Value>> {
    let username = body.username.trim().to_string();
    let found = st.with_db(move |c| db::user_by_name(c, &username)).await?;
    let (uid, hash) = found.ok_or(AppError::Unauthorized)?;
    if !verify_password(body.password, hash).await {
        return Err(AppError::Unauthorized);
    }
    let token = new_token();
    let t = token.clone();
    let user = st
        .with_db(move |c| {
            db::create_session(c, &t, uid)?;
            db::user_json(c, uid)
        })
        .await?;
    Ok(Json(json!({ "token": token, "user": user })))
}

async fn logout(State(st): State<AppState>, auth: AuthUser) -> Res<Json<Value>> {
    let t = auth.token.clone();
    st.with_db(move |c| db::delete_session(c, &t)).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn me(State(st): State<AppState>, auth: AuthUser) -> Res<Json<Value>> {
    let id = auth.id;
    Ok(Json(st.with_db(move |c| db::user_json(c, id)).await?))
}

#[derive(Deserialize)]
struct SearchQuery {
    q: String,
}

async fn search_users(
    State(st): State<AppState>,
    _auth: AuthUser,
    Query(q): Query<SearchQuery>,
) -> Res<Json<Value>> {
    let term = q.q.trim().to_string();
    if term.is_empty() {
        return Ok(Json(json!([])));
    }
    let users = st.with_db(move |c| db::search_users(c, &term, 20)).await?;
    Ok(Json(Value::Array(users)))
}

// ---------- handlers: guilds & channels ----------

#[derive(Deserialize)]
struct NameBody {
    name: String,
}

async fn list_guilds(State(st): State<AppState>, auth: AuthUser) -> Res<Json<Value>> {
    let id = auth.id;
    Ok(Json(Value::Array(
        st.with_db(move |c| db::list_guilds(c, id)).await?,
    )))
}

async fn create_guild(
    State(st): State<AppState>,
    auth: AuthUser,
    Json(body): Json<NameBody>,
) -> Res<Json<Value>> {
    let name = clean_name(&body.name, "server")?;
    let uid = auth.id;
    let detail = st
        .with_db(move |c| {
            let gid = db::create_guild(c, uid, &name)?;
            db::guild_detail(c, gid)
        })
        .await?;
    Ok(Json(detail))
}

async fn guild_detail(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(gid): Path<i64>,
) -> Res<Json<Value>> {
    let uid = auth.id;
    let v = st
        .with_db(move |c| {
            if db::guild_owner(c, gid)?.is_none() {
                return Err(AppError::NotFound);
            }
            if !db::is_guild_member(c, gid, uid)? {
                return Err(AppError::Forbidden);
            }
            db::guild_detail(c, gid)
        })
        .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct NewChannel {
    name: String,
    #[serde(default = "default_kind")]
    kind: String,
}

fn default_kind() -> String {
    "text".into()
}

async fn create_channel(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(gid): Path<i64>,
    Json(body): Json<NewChannel>,
) -> Res<Json<Value>> {
    let name = clean_name(&body.name, "channel")?;
    if body.kind != "text" && body.kind != "voice" {
        return Err(AppError::BadRequest("kind must be text or voice".into()));
    }
    let uid = auth.id;
    let kind = body.kind;
    let (channel, members) = st
        .with_db(move |c| {
            let owner = db::guild_owner(c, gid)?.ok_or(AppError::NotFound)?;
            if owner != uid {
                return Err(AppError::Forbidden);
            }
            let cid = db::create_channel(c, gid, &name, &kind)?;
            Ok((db::channel_json(c, cid)?, db::guild_member_ids(c, gid)?))
        })
        .await?;
    st.send_to(
        &members,
        &json!({ "t": "channel_create", "channel": channel }),
    );
    Ok(Json(channel))
}

async fn create_invite(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(gid): Path<i64>,
) -> Res<Json<Value>> {
    let uid = auth.id;
    let code = Uuid::new_v4().simple().to_string()[..10].to_string();
    let c2 = code.clone();
    st.with_db(move |c| {
        if db::guild_owner(c, gid)?.is_none() {
            return Err(AppError::NotFound);
        }
        if !db::is_guild_member(c, gid, uid)? {
            return Err(AppError::Forbidden);
        }
        db::create_invite(c, gid, &c2)
    })
    .await?;
    Ok(Json(json!({ "code": code })))
}

#[derive(Deserialize)]
struct JoinBody {
    code: String,
}

async fn join_guild(
    State(st): State<AppState>,
    auth: AuthUser,
    Json(body): Json<JoinBody>,
) -> Res<Json<Value>> {
    let uid = auth.id;
    let code = body.code.trim().to_string();
    let (detail, members, user) = st
        .with_db(move |c| {
            let gid = db::join_guild(c, &code, uid)?;
            Ok((
                db::guild_detail(c, gid)?,
                db::guild_member_ids(c, gid)?,
                db::user_json(c, uid)?,
            ))
        })
        .await?;
    let gid = detail["id"].clone();
    st.send_to(
        &members,
        &json!({ "t": "guild_member_join", "guild_id": gid, "user": user }),
    );
    st.introduce_presence(uid, &members);
    Ok(Json(detail))
}

// ---------- handlers: DMs & groups ----------

#[derive(Deserialize)]
struct NewDm {
    user_ids: Vec<i64>,
    name: Option<String>,
}

async fn list_dms(State(st): State<AppState>, auth: AuthUser) -> Res<Json<Value>> {
    let uid = auth.id;
    Ok(Json(Value::Array(
        st.with_db(move |c| db::list_private_channels(c, uid))
            .await?,
    )))
}

async fn create_dm(
    State(st): State<AppState>,
    auth: AuthUser,
    Json(body): Json<NewDm>,
) -> Res<Json<Value>> {
    let uid = auth.id;
    let mut others: Vec<i64> = body.user_ids.into_iter().filter(|u| *u != uid).collect();
    others.sort_unstable();
    others.dedup();
    if others.is_empty() {
        return Err(AppError::BadRequest("pick at least one other user".into()));
    }
    if others.len() > 19 {
        return Err(AppError::BadRequest(
            "groups are limited to 20 members".into(),
        ));
    }
    let group_name = match body
        .name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
    {
        Some(n) => Some(clean_name(n, "group")?),
        None => None,
    };
    let (channel, created, members) = st
        .with_db(move |c| {
            for o in &others {
                if !db::user_exists(c, *o)? {
                    return Err(AppError::BadRequest("unknown user".into()));
                }
            }
            if others.len() == 1 && db::blocked_either(c, uid, others[0])? {
                return Err(AppError::BadRequest("you cannot message this user".into()));
            }
            if others.len() == 1 {
                if let Some(existing) = db::find_dm(c, uid, others[0])? {
                    return Ok((db::channel_json(c, existing)?, false, vec![uid, others[0]]));
                }
                let cid = db::create_private_channel(c, "dm", "", &[uid, others[0]])?;
                return Ok((db::channel_json(c, cid)?, true, vec![uid, others[0]]));
            }
            let mut members = others.clone();
            members.push(uid);
            let name = match group_name {
                Some(n) => n,
                None => {
                    let mut names = Vec::new();
                    for m in &members {
                        names.push(
                            db::user_json(c, *m)?["username"]
                                .as_str()
                                .unwrap_or("?")
                                .to_string(),
                        );
                    }
                    names.join(", ")
                }
            };
            let cid = db::create_private_channel(c, "group", &name, &members)?;
            db::set_channel_owner(c, cid, Some(uid))?;
            Ok((db::channel_json(c, cid)?, true, members))
        })
        .await?;
    if created {
        st.send_to(&members, &json!({ "t": "dm_create", "channel": channel }));
        for m in &members {
            st.introduce_presence(*m, &members);
        }
    }
    Ok(Json(channel))
}

// ---------- handlers: group admin (the person who made the group) ----------

#[derive(Deserialize)]
struct AddMembers {
    user_ids: Vec<i64>,
}

/// Only for groups; returns the group's `owner_id` or an error telling why the caller may not manage it.
fn require_group_owner(c: &rusqlite::Connection, cid: i64, uid: i64) -> Res<()> {
    let (_, kind) = db::channel_info(c, cid)?.ok_or(AppError::NotFound)?;
    if kind != "group" {
        return Err(AppError::BadRequest(
            "only group chats have members to manage".into(),
        ));
    }
    if !db::can_access(c, cid, uid)? {
        return Err(AppError::Forbidden);
    }
    if db::channel_owner(c, cid)? != Some(uid) {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

/// Group admin adds people. Everyone who is in the group afterwards gets the updated group.
async fn add_group_members(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(cid): Path<i64>,
    Json(body): Json<AddMembers>,
) -> Res<Json<Value>> {
    let uid = auth.id;
    let (channel, members, added) = st
        .with_db(move |c| {
            require_group_owner(c, cid, uid)?;
            let mut current = db::channel_member_ids(c, cid)?;
            let mut added = Vec::new();
            for u in body.user_ids {
                if current.contains(&u) {
                    continue;
                }
                if !db::user_exists(c, u)? {
                    return Err(AppError::BadRequest("unknown user".into()));
                }
                if db::blocked_either(c, uid, u)? {
                    return Err(AppError::BadRequest("you cannot add this user".into()));
                }
                if current.len() >= 20 {
                    return Err(AppError::BadRequest(
                        "groups are limited to 20 members".into(),
                    ));
                }
                db::add_channel_member(c, cid, u)?;
                current.push(u);
                added.push(u);
            }
            Ok((db::channel_json(c, cid)?, current, added))
        })
        .await?;
    // new members get the whole group, existing ones the updated member list
    st.send_to(&added, &json!({ "t": "dm_create", "channel": channel }));
    let existing: Vec<i64> = members
        .iter()
        .copied()
        .filter(|m| !added.contains(m))
        .collect();
    st.send_to(
        &existing,
        &json!({ "t": "channel_update", "channel": channel }),
    );
    for m in &added {
        st.introduce_presence(*m, &members);
    }
    Ok(Json(channel))
}

/// The group admin removes someone (kick), or any member removes themselves (leave).
/// When the admin leaves, the oldest remaining member becomes admin.
async fn remove_group_member(
    State(st): State<AppState>,
    auth: AuthUser,
    Path((cid, target)): Path<(i64, i64)>,
) -> Res<Json<Value>> {
    let uid = auth.id;
    let (channel, remaining) = st
        .with_db(move |c| {
            let (_, kind) = db::channel_info(c, cid)?.ok_or(AppError::NotFound)?;
            if kind != "group" {
                return Err(AppError::BadRequest(
                    "only group chats have members to manage".into(),
                ));
            }
            if target == uid {
                if !db::can_access(c, cid, uid)? {
                    return Err(AppError::Forbidden);
                }
            } else {
                require_group_owner(c, cid, uid)?;
                if !db::channel_member_ids(c, cid)?.contains(&target) {
                    return Err(AppError::NotFound);
                }
            }
            db::remove_channel_member(c, cid, target)?;
            let remaining = db::channel_member_ids(c, cid)?;
            if db::channel_owner(c, cid)? == Some(target) {
                db::set_channel_owner(c, cid, remaining.iter().copied().min())?;
            }
            Ok((db::channel_json(c, cid)?, remaining))
        })
        .await?;
    // someone removed from a group must not stay in its call
    let in_this_call = {
        let h = st.hub.lock().unwrap_or_else(|e| e.into_inner());
        h.user_voice.get(&target) == Some(&cid)
    };
    if in_this_call {
        ws::leave_voice(&st, target).await;
    }
    st.send_to(
        &[target],
        &json!({ "t": "channel_remove", "channel_id": cid }),
    );
    st.send_to(
        &remaining,
        &json!({ "t": "channel_update", "channel": channel }),
    );
    Ok(Json(channel))
}

// ---------- handlers: pinned messages ----------

/// Who may pin: anyone in a DM or group; in a server, the server owner.
fn require_pin_rights(c: &rusqlite::Connection, cid: i64, uid: i64) -> Res<()> {
    let (gid, _) = db::channel_info(c, cid)?.ok_or(AppError::NotFound)?;
    if !db::can_access(c, cid, uid)? {
        return Err(AppError::Forbidden);
    }
    if let Some(gid) = gid
        && db::guild_owner(c, gid)? != Some(uid)
    {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

async fn list_pins(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(cid): Path<i64>,
) -> Res<Json<Value>> {
    let uid = auth.id;
    let pins = st
        .with_db(move |c| {
            if !db::can_access(c, cid, uid)? {
                return Err(AppError::Forbidden);
            }
            db::list_pins(c, cid)
        })
        .await?;
    Ok(Json(Value::Array(pins)))
}

async fn set_pinned(st: AppState, uid: i64, cid: i64, mid: i64, pinned: bool) -> Res<Json<Value>> {
    let (msg, members) = st
        .with_db(move |c| {
            require_pin_rights(c, cid, uid)?;
            db::set_pin(c, cid, mid, uid, pinned)?;
            Ok((db::message_json(c, mid)?, db::channel_member_ids(c, cid)?))
        })
        .await?;
    st.send_to(
        &members,
        &json!({ "t": "pin_update", "channel_id": cid, "message": msg, "pinned": pinned }),
    );
    Ok(Json(msg))
}

async fn pin_message(
    State(st): State<AppState>,
    auth: AuthUser,
    Path((cid, mid)): Path<(i64, i64)>,
) -> Res<Json<Value>> {
    set_pinned(st, auth.id, cid, mid, true).await
}

async fn unpin_message(
    State(st): State<AppState>,
    auth: AuthUser,
    Path((cid, mid)): Path<(i64, i64)>,
) -> Res<Json<Value>> {
    set_pinned(st, auth.id, cid, mid, false).await
}

// ---------- handlers: messages ----------

#[derive(Deserialize)]
struct HistoryQuery {
    before: Option<i64>,
    limit: Option<i64>,
}

async fn list_messages(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(cid): Path<i64>,
    Query(q): Query<HistoryQuery>,
) -> Res<Json<Value>> {
    let uid = auth.id;
    let limit = q.limit.unwrap_or(50).clamp(1, 100);
    let before = q.before;
    let msgs = st
        .with_db(move |c| {
            if !db::can_access(c, cid, uid)? {
                return Err(AppError::Forbidden);
            }
            db::list_messages(c, cid, before, limit)
        })
        .await?;
    Ok(Json(Value::Array(msgs)))
}

#[derive(Deserialize)]
struct NewMessage {
    #[serde(default)]
    content: String,
    attachment_id: Option<i64>,
    #[serde(default)]
    attachment_ids: Vec<i64>,
    /// id of the message this one replies to (must be in the same chat)
    reply_to: Option<i64>,
}

async fn post_message(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(cid): Path<i64>,
    Json(body): Json<NewMessage>,
) -> Res<Json<Value>> {
    let content = body.content.trim().to_string();
    if content.chars().count() > 4000 {
        return Err(AppError::BadRequest(
            "message too long (max 4000 characters)".into(),
        ));
    }
    let mut attachments = body.attachment_ids.clone();
    attachments.extend(body.attachment_id);
    if content.is_empty() && attachments.is_empty() {
        return Err(AppError::BadRequest("message is empty".into()));
    }
    let uid = auth.id;
    let reply_to = body.reply_to;
    let (msg, members) = st
        .with_db(move |c| {
            let (_, kind) = db::channel_info(c, cid)?.ok_or(AppError::NotFound)?;
            if !db::can_access(c, cid, uid)? {
                return Err(AppError::Forbidden);
            }
            if kind == "voice" {
                return Err(AppError::BadRequest(
                    "cannot post messages in a voice channel".into(),
                ));
            }
            let members = db::channel_member_ids(c, cid)?;
            if kind == "dm" {
                for m in members.iter().filter(|m| **m != uid) {
                    if db::blocked_either(c, uid, *m)? {
                        return Err(AppError::BadRequest("you cannot message this user".into()));
                    }
                }
            }
            let msg = db::insert_message(c, cid, uid, &content, &attachments, reply_to)?;
            Ok((msg, members))
        })
        .await?;
    st.send_to(&members, &json!({ "t": "message_create", "message": msg }));
    Ok(Json(msg))
}

// ---------- handlers: files ----------

fn safe_filename(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("file");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '"' | '<' | '>' | ':' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .take(100)
        .collect();
    let cleaned = cleaned.trim().to_string();
    if cleaned.is_empty() {
        "file".into()
    } else {
        cleaned
    }
}

/// Which uploads may be shown inline (images, and mp4/webm video that was checked below).
fn is_inline_mime(m: &str) -> bool {
    SAFE_INLINE_MIME.contains(&m) || INLINE_VIDEO_MIME.contains(&m)
}

fn too_large() -> AppError {
    AppError::BadRequest("file too large (max 25 MB, videos up to 250 MB)".into())
}

async fn upload(State(st): State<AppState>, auth: AuthUser, mut mp: Multipart) -> Res<Json<Value>> {
    use tokio::io::AsyncWriteExt;
    let mut field = loop {
        match mp
            .next_field()
            .await
            .map_err(|e| AppError::BadRequest(format!("bad upload: {e}")))?
        {
            Some(f) if f.name() == Some("file") => break f,
            Some(_) => continue,
            None => return Err(AppError::BadRequest("missing 'file' field".into())),
        }
    };
    let filename = safe_filename(field.file_name().unwrap_or("file"));
    let declared = field
        .content_type()
        .unwrap_or("application/octet-stream")
        .to_ascii_lowercase();
    let limit = if declared.starts_with("video/") {
        MAX_VIDEO_BYTES
    } else {
        MAX_UPLOAD_BYTES
    };

    // Stream to disk: a 250 MB video must never sit in memory.
    let stored = Uuid::new_v4().simple().to_string();
    let path = st.upload_dir.join(&stored);
    let mut file = tokio::fs::File::create(&path).await?;
    let mut size = 0usize;
    let mut head: Vec<u8> = Vec::with_capacity(16);
    let result: Res<()> = async {
        while let Some(chunk) = field
            .chunk()
            .await
            .map_err(|e| AppError::BadRequest(format!("bad upload: {e}")))?
        {
            size += chunk.len();
            if size > limit {
                return Err(too_large());
            }
            if head.len() < 16 {
                let take = (16 - head.len()).min(chunk.len());
                head.extend_from_slice(&chunk[..take]);
            }
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        Ok(())
    }
    .await;
    drop(file);
    if let Err(e) = result {
        let _ = tokio::fs::remove_file(&path).await;
        return Err(e);
    }
    if size == 0 {
        let _ = tokio::fs::remove_file(&path).await;
        return Err(AppError::BadRequest("empty file".into()));
    }

    // The declared type is only trusted for inline display after checking the file's own header.
    let mp4 = declared == "video/mp4" && head.len() >= 8 && &head[4..8] == b"ftyp";
    let webm = declared == "video/webm" && head.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]);
    let mime = if SAFE_INLINE_MIME.contains(&declared.as_str()) || mp4 || webm {
        declared
    } else {
        "application/octet-stream".to_string()
    };
    let uid = auth.id;
    let size = size as i64;
    let (f2, m2, s2) = (filename.clone(), mime.clone(), stored.clone());
    let id = st
        .with_db(move |c| db::insert_attachment(c, uid, &f2, &m2, size, &s2))
        .await?;
    Ok(Json(
        json!({ "id": id, "filename": filename, "mime": mime, "size": size }),
    ))
}

/// Parse a single `bytes=a-b` / `bytes=a-` / `bytes=-n` range against a file of `len` bytes.
/// `None` = not satisfiable.
pub fn parse_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    if spec.contains(',') || len == 0 {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    let (start, end) = if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        if n == 0 {
            return None;
        }
        (len.saturating_sub(n), len - 1)
    } else {
        let start: u64 = a.parse().ok()?;
        let end = if b.is_empty() {
            len - 1
        } else {
            b.parse::<u64>().ok()?.min(len - 1)
        };
        (start, end)
    };
    (start <= end && start < len).then_some((start, end))
}

async fn download(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(aid): Path<i64>,
    headers: axum::http::HeaderMap,
) -> Res<Response> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let uid = auth.id;
    let row = st
        .with_db(move |c| {
            let row = db::attachment_row(c, aid)?.ok_or(AppError::NotFound)?;
            if !db::can_download(c, aid, uid, row.uploader_id)? {
                return Err(AppError::Forbidden);
            }
            Ok(row)
        })
        .await?;
    let mut file = tokio::fs::File::open(st.upload_dir.join(&row.stored_name))
        .await
        .map_err(|_| AppError::NotFound)?;
    let len = file.metadata().await?.len();
    let inline = is_inline_mime(&row.mime);
    let ascii_name: String = row
        .filename
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let disposition = format!(
        "{}; filename=\"{}\"",
        if inline { "inline" } else { "attachment" },
        ascii_name
    );

    // Range requests let <video> seek without downloading everything.
    let (status, start, end) = match headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        Some(r) => match parse_range(r, len) {
            Some((a, b)) => (axum::http::StatusCode::PARTIAL_CONTENT, a, b),
            None => {
                let mut resp = axum::http::StatusCode::RANGE_NOT_SATISFIABLE.into_response();
                if let Ok(v) = HeaderValue::from_str(&format!("bytes */{len}")) {
                    resp.headers_mut().insert(header::CONTENT_RANGE, v);
                }
                return Ok(resp);
            }
        },
        None => (axum::http::StatusCode::OK, 0, len.saturating_sub(1)),
    };
    let body_len = if len == 0 { 0 } else { end - start + 1 };
    file.seek(std::io::SeekFrom::Start(start)).await?;
    let body =
        axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(file.take(body_len)));
    let mut resp = Response::new(body);
    *resp.status_mut() = status;
    let h = resp.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&row.mime)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(body_len));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if status == axum::http::StatusCode::PARTIAL_CONTENT
        && let Ok(v) = HeaderValue::from_str(&format!("bytes {start}-{end}/{len}"))
    {
        h.insert(header::CONTENT_RANGE, v);
    }
    h.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&disposition).unwrap_or(HeaderValue::from_static("attachment")),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    Ok(resp)
}

// ---------- avatars ----------

/// Identify an image by its magic bytes; the declared content type is never trusted.
fn sniff_image(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("image/png")
    } else if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if b.len() > 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn avatar_path(st: &AppState, uid: i64) -> std::path::PathBuf {
    st.upload_dir.join(format!("avatar-{uid}"))
}

/// Tell the user and everyone who shares a guild/chat with them that their profile changed.
pub(crate) async fn announce_user_update(st: &AppState, uid: i64) -> Res<Value> {
    let (user, peers) = st
        .with_db(move |c| Ok((db::user_json(c, uid)?, db::peers(c, uid)?)))
        .await?;
    let mut targets = peers;
    targets.push(uid);
    st.send_to(&targets, &json!({ "t": "user_update", "user": user }));
    Ok(user)
}

async fn set_avatar(
    State(st): State<AppState>,
    auth: AuthUser,
    mut mp: Multipart,
) -> Res<Json<Value>> {
    let field = loop {
        match mp
            .next_field()
            .await
            .map_err(|e| AppError::BadRequest(format!("bad upload: {e}")))?
        {
            Some(f) if f.name() == Some("file") => break f,
            Some(_) => continue,
            None => return Err(AppError::BadRequest("missing 'file' field".into())),
        }
    };
    let data = field
        .bytes()
        .await
        .map_err(|e| AppError::BadRequest(format!("bad upload: {e}")))?;
    if data.is_empty() {
        return Err(AppError::BadRequest("empty file".into()));
    }
    if data.len() > MAX_AVATAR_BYTES {
        return Err(AppError::BadRequest(
            "profile photo too large (max 2 MB)".into(),
        ));
    }
    let mime = sniff_image(&data).ok_or_else(|| {
        AppError::BadRequest("profile photo must be a PNG, JPEG, GIF or WebP image".into())
    })?;
    let uid = auth.id;
    tokio::fs::write(avatar_path(&st, uid), &data).await?;
    st.with_db(move |c| db::set_avatar(c, uid, mime)).await?;
    Ok(Json(announce_user_update(&st, uid).await?))
}

async fn delete_avatar(State(st): State<AppState>, auth: AuthUser) -> Res<Json<Value>> {
    let uid = auth.id;
    st.with_db(move |c| db::clear_avatar(c, uid)).await?;
    let _ = tokio::fs::remove_file(avatar_path(&st, uid)).await;
    Ok(Json(announce_user_update(&st, uid).await?))
}

async fn get_avatar(
    State(st): State<AppState>,
    _auth: AuthUser,
    Path(uid): Path<i64>,
) -> Res<Response> {
    let (mime, _) = st
        .with_db(move |c| db::avatar_info(c, uid))
        .await?
        .ok_or(AppError::NotFound)?;
    let bytes = tokio::fs::read(avatar_path(&st, uid))
        .await
        .map_err(|_| AppError::NotFound)?;
    let mut resp = bytes.into_response();
    let h = resp.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    // The client puts the avatar version in the URL, so a changed photo is a new URL.
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=31536000, immutable"),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    Ok(resp)
}

// ---------- config & app updates ----------

/// Public, non-secret settings the client needs. `DL_GIPHY_KEY` enables the GIF picker
/// (a Giphy API key is designed to be used from clients).
async fn config() -> Json<Value> {
    let key = std::env::var("DL_GIPHY_KEY")
        .ok()
        .filter(|k| !k.trim().is_empty());
    Json(json!({ "giphy_key": key, "server_version": env!("CARGO_PKG_VERSION") }))
}

#[derive(Deserialize)]
struct UpdateQuery {
    base: Option<String>,
}

/// Serves files from `<data>/updates` (latest.json, installers, signatures) without login,
/// because the desktop updater downloads them before anyone is signed in.
async fn update_file(
    State(st): State<AppState>,
    Path(file): Path<String>,
    Query(q): Query<UpdateQuery>,
) -> Res<Response> {
    let ok = !file.is_empty()
        && file.len() <= 128
        && !file.starts_with('.')
        && file
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
    if !ok {
        return Err(AppError::NotFound);
    }
    let dir = st
        .upload_dir
        .parent()
        .map(|p| p.join("updates"))
        .ok_or(AppError::NotFound)?;
    let mut bytes = tokio::fs::read(dir.join(&file))
        .await
        .map_err(|_| AppError::NotFound)?;
    // latest.json is written with `__BASE__` where the server's public address belongs; the client
    // tells us the address it used, so the links stay correct when the address changes. The
    // download itself is verified against the signing key built into the app, so a wrong
    // address can at worst make an update fail, never install something unsigned.
    if file == "latest.json"
        && let Some(base) = q.base.as_deref().map(|b| b.trim().trim_end_matches('/'))
        && (base.starts_with("https://") || base.starts_with("http://"))
        && !base
            .chars()
            .any(|c| c.is_whitespace() || c == '"' || c == '\\')
    {
        bytes = String::from_utf8_lossy(&bytes)
            .replace("__BASE__", base)
            .into_bytes();
    }
    let ctype = if file.ends_with(".json") {
        "application/json"
    } else if file.ends_with(".sig") {
        "text/plain"
    } else {
        "application/octet-stream"
    };
    let mut resp = bytes.into_response();
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(ctype));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    Ok(resp)
}

#[cfg(test)]
mod tests {
    use super::parse_range;

    #[test]
    fn range_parsing() {
        assert_eq!(parse_range("bytes=0-9", 100), Some((0, 9)));
        assert_eq!(parse_range("bytes=90-", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=50-5000", 100), Some((50, 99)));
        assert_eq!(parse_range("bytes=100-", 100), None);
        assert_eq!(parse_range("bytes=9-3", 100), None);
        assert_eq!(parse_range("bytes=0-1,5-6", 100), None);
        assert_eq!(parse_range("bytes=-0", 100), None);
        assert_eq!(parse_range("items=0-1", 100), None);
        assert_eq!(parse_range("bytes=0-1", 0), None);
    }
}
