use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::{AppError, Res};

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn init(c: &Connection) -> Res<()> {
    c.execute_batch(
        "PRAGMA foreign_keys=ON;
         PRAGMA journal_mode=WAL;
         CREATE TABLE IF NOT EXISTS users(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE COLLATE NOCASE,
            pass_hash TEXT NOT NULL,
            created_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS sessions(
            token TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS guilds(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            owner_id INTEGER NOT NULL REFERENCES users(id),
            created_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS guild_members(
            guild_id INTEGER NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY(guild_id, user_id));
         CREATE TABLE IF NOT EXISTS channels(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            guild_id INTEGER REFERENCES guilds(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK(kind IN ('text','voice','dm','group')),
            name TEXT NOT NULL,
            created_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS channel_members(
            channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY(channel_id, user_id));
         CREATE TABLE IF NOT EXISTS invites(
            code TEXT PRIMARY KEY,
            guild_id INTEGER NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS attachments(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uploader_id INTEGER NOT NULL REFERENCES users(id),
            filename TEXT NOT NULL,
            mime TEXT NOT NULL,
            size INTEGER NOT NULL,
            stored_name TEXT NOT NULL,
            created_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS messages(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
            author_id INTEGER NOT NULL REFERENCES users(id),
            content TEXT NOT NULL,
            attachment_id INTEGER REFERENCES attachments(id),
            created_at INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_id, id);
         CREATE INDEX IF NOT EXISTS idx_channels_guild ON channels(guild_id);",
    )?;
    migrate(c)?;
    Ok(())
}

/// Additive migrations for databases created by earlier versions (never destructive).
fn migrate(c: &Connection) -> Res<()> {
    let has = |col: &str| -> Res<bool> {
        let mut st = c.prepare("PRAGMA table_info(users)")?;
        let names = st
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(names.iter().any(|n| n == col))
    };
    if !has("avatar_v")? {
        c.execute("ALTER TABLE users ADD COLUMN avatar_v INTEGER", [])?;
    }
    if !has("avatar_mime")? {
        c.execute("ALTER TABLE users ADD COLUMN avatar_mime TEXT", [])?;
    }
    for (col, ddl) in [
        ("nickname", "ALTER TABLE users ADD COLUMN nickname TEXT"),
        ("bio", "ALTER TABLE users ADD COLUMN bio TEXT"),
        (
            "connections",
            "ALTER TABLE users ADD COLUMN connections TEXT",
        ),
        (
            "disabled",
            "ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0",
        ),
    ] {
        if !has(col)? {
            c.execute(ddl, [])?;
        }
    }
    // group owner (the person who made the group) and message replies
    let table_has = |table: &str, col: &str| -> Res<bool> {
        let mut st = c.prepare(&format!("PRAGMA table_info({table})"))?;
        let names = st
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(names.iter().any(|n| n == col))
    };
    if !table_has("channels", "owner_id")? {
        c.execute("ALTER TABLE channels ADD COLUMN owner_id INTEGER", [])?;
    }
    if !table_has("messages", "reply_to")? {
        c.execute("ALTER TABLE messages ADD COLUMN reply_to INTEGER", [])?;
    }
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS pins(
            channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
            message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
            pinned_by INTEGER NOT NULL REFERENCES users(id),
            pinned_at INTEGER NOT NULL,
            PRIMARY KEY(channel_id, message_id));",
    )?;
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS message_attachments(
            message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
            attachment_id INTEGER NOT NULL REFERENCES attachments(id),
            pos INTEGER NOT NULL,
            PRIMARY KEY(message_id, attachment_id));
         CREATE INDEX IF NOT EXISTS idx_msgatt_att ON message_attachments(attachment_id);",
    )?;
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS friendships(
            a INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            b INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            requester INTEGER NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('pending','accepted')),
            created_at INTEGER NOT NULL,
            PRIMARY KEY(a, b), CHECK(a < b));
         CREATE TABLE IF NOT EXISTS blocks(
            blocker INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            blocked INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL,
            PRIMARY KEY(blocker, blocked));
         CREATE TABLE IF NOT EXISTS reports(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            reporter INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            reported INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            message_id INTEGER,
            reason TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            handled INTEGER NOT NULL DEFAULT 0);",
    )?;
    Ok(())
}

/// Public JSON shape of a user. `avatar` is a version number (null = no photo) used for cache busting.
pub fn user_value(
    id: i64,
    username: String,
    avatar: Option<i64>,
    nickname: Option<String>,
) -> Value {
    json!({ "id": id, "username": username, "avatar": avatar, "nickname": nickname })
}

pub fn set_avatar(c: &Connection, uid: i64, mime: &str) -> Res<i64> {
    let v = now_ms();
    c.execute(
        "UPDATE users SET avatar_v = ?2, avatar_mime = ?3 WHERE id = ?1",
        params![uid, v, mime],
    )?;
    Ok(v)
}

pub fn clear_avatar(c: &Connection, uid: i64) -> Res<()> {
    c.execute(
        "UPDATE users SET avatar_v = NULL, avatar_mime = NULL WHERE id = ?1",
        params![uid],
    )?;
    Ok(())
}

/// (mime, version) of a user's avatar, if they have one.
pub fn avatar_info(c: &Connection, uid: i64) -> Res<Option<(String, i64)>> {
    Ok(c.query_row(
        "SELECT avatar_mime, avatar_v FROM users WHERE id = ?1 AND avatar_v IS NOT NULL",
        params![uid],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?)
}

// ---------- users & sessions ----------

pub fn create_user(c: &Connection, username: &str, hash: &str) -> Res<i64> {
    match c.execute(
        "INSERT INTO users(username, pass_hash, created_at) VALUES (?1, ?2, ?3)",
        params![username, hash, now_ms()],
    ) {
        Ok(_) => Ok(c.last_insert_rowid()),
        Err(rusqlite::Error::SqliteFailure(e, _))
            if e.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            Err(AppError::Conflict("username already taken".into()))
        }
        Err(e) => Err(e.into()),
    }
}

pub fn user_by_name(c: &Connection, username: &str) -> Res<Option<(i64, String)>> {
    Ok(c.query_row(
        "SELECT id, pass_hash FROM users WHERE username = ?1 AND disabled = 0",
        params![username],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?)
}

pub fn create_session(c: &Connection, token: &str, user_id: i64) -> Res<()> {
    c.execute(
        "INSERT INTO sessions(token, user_id, created_at) VALUES (?1, ?2, ?3)",
        params![token, user_id, now_ms()],
    )?;
    Ok(())
}

pub fn user_for_token(c: &Connection, token: &str) -> Res<Option<i64>> {
    Ok(c.query_row(
        "SELECT s.user_id FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token = ?1 AND u.disabled = 0",
        params![token],
        |r| r.get(0),
    )
    .optional()?)
}

pub fn delete_session(c: &Connection, token: &str) -> Res<()> {
    c.execute("DELETE FROM sessions WHERE token = ?1", params![token])?;
    Ok(())
}

pub fn user_json(c: &Connection, id: i64) -> Res<Value> {
    c.query_row(
        "SELECT id, username, avatar_v, nickname FROM users WHERE id = ?1",
        params![id],
        |r| Ok(user_value(r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )
    .optional()?
    .ok_or(AppError::NotFound)
}

pub fn search_users(c: &Connection, q: &str, limit: i64) -> Res<Vec<Value>> {
    let pattern = format!("%{}%", q.replace(['%', '_'], ""));
    let mut st = c.prepare(
        "SELECT id, username, avatar_v, nickname FROM users
         WHERE (username LIKE ?1 OR nickname LIKE ?1) AND disabled = 0 ORDER BY username LIMIT ?2",
    )?;
    let rows = st.query_map(params![pattern, limit], |r| {
        Ok(user_value(r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

// ---------- guilds ----------

pub fn create_guild(c: &Connection, owner: i64, name: &str) -> Res<i64> {
    c.execute(
        "INSERT INTO guilds(name, owner_id, created_at) VALUES (?1, ?2, ?3)",
        params![name, owner, now_ms()],
    )?;
    let gid = c.last_insert_rowid();
    c.execute(
        "INSERT INTO guild_members(guild_id, user_id) VALUES (?1, ?2)",
        params![gid, owner],
    )?;
    create_channel(c, gid, "general", "text")?;
    create_channel(c, gid, "General", "voice")?;
    Ok(gid)
}

pub fn is_guild_member(c: &Connection, gid: i64, uid: i64) -> Res<bool> {
    Ok(c.query_row(
        "SELECT 1 FROM guild_members WHERE guild_id = ?1 AND user_id = ?2",
        params![gid, uid],
        |_| Ok(()),
    )
    .optional()?
    .is_some())
}

pub fn guild_owner(c: &Connection, gid: i64) -> Res<Option<i64>> {
    Ok(c.query_row(
        "SELECT owner_id FROM guilds WHERE id = ?1",
        params![gid],
        |r| r.get(0),
    )
    .optional()?)
}

pub fn guild_member_ids(c: &Connection, gid: i64) -> Res<Vec<i64>> {
    let mut st = c.prepare("SELECT user_id FROM guild_members WHERE guild_id = ?1")?;
    let rows = st.query_map(params![gid], |r| r.get(0))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn list_guilds(c: &Connection, uid: i64) -> Res<Vec<Value>> {
    let mut st = c.prepare(
        "SELECT g.id, g.name, g.owner_id FROM guilds g
         JOIN guild_members m ON m.guild_id = g.id WHERE m.user_id = ?1 ORDER BY g.id",
    )?;
    let rows = st.query_map(params![uid], |r| {
        Ok(json!({
            "id": r.get::<_, i64>(0)?,
            "name": r.get::<_, String>(1)?,
            "owner_id": r.get::<_, i64>(2)?,
        }))
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn guild_detail(c: &Connection, gid: i64) -> Res<Value> {
    let (name, owner): (String, i64) = c
        .query_row(
            "SELECT name, owner_id FROM guilds WHERE id = ?1",
            params![gid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or(AppError::NotFound)?;
    let mut st = c.prepare("SELECT id FROM channels WHERE guild_id = ?1 ORDER BY id")?;
    let ids: Vec<i64> = st
        .query_map(params![gid], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    let mut channels = Vec::new();
    for id in ids {
        channels.push(channel_json(c, id)?);
    }
    let mut members = Vec::new();
    for uid in guild_member_ids(c, gid)? {
        members.push(user_json(c, uid)?);
    }
    Ok(
        json!({ "id": gid, "name": name, "owner_id": owner, "channels": channels, "members": members }),
    )
}

pub fn create_invite(c: &Connection, gid: i64, code: &str) -> Res<()> {
    c.execute(
        "INSERT INTO invites(code, guild_id, created_at) VALUES (?1, ?2, ?3)",
        params![code, gid, now_ms()],
    )?;
    Ok(())
}

pub fn join_guild(c: &Connection, code: &str, uid: i64) -> Res<i64> {
    let gid: i64 = c
        .query_row(
            "SELECT guild_id FROM invites WHERE code = ?1",
            params![code],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(AppError::NotFound)?;
    c.execute(
        "INSERT OR IGNORE INTO guild_members(guild_id, user_id) VALUES (?1, ?2)",
        params![gid, uid],
    )?;
    Ok(gid)
}

// ---------- channels ----------

pub fn create_channel(c: &Connection, gid: i64, name: &str, kind: &str) -> Res<i64> {
    c.execute(
        "INSERT INTO channels(guild_id, kind, name, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![gid, kind, name, now_ms()],
    )?;
    Ok(c.last_insert_rowid())
}

pub fn channel_info(c: &Connection, cid: i64) -> Res<Option<(Option<i64>, String)>> {
    Ok(c.query_row(
        "SELECT guild_id, kind FROM channels WHERE id = ?1",
        params![cid],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?)
}

pub fn channel_member_ids(c: &Connection, cid: i64) -> Res<Vec<i64>> {
    match channel_info(c, cid)? {
        None => Err(AppError::NotFound),
        Some((Some(gid), _)) => guild_member_ids(c, gid),
        Some((None, _)) => {
            let mut st = c.prepare("SELECT user_id FROM channel_members WHERE channel_id = ?1")?;
            let rows = st.query_map(params![cid], |r| r.get(0))?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        }
    }
}

/// Ok(true) if the user may read/write the channel; NotFound if it does not exist.
pub fn can_access(c: &Connection, cid: i64, uid: i64) -> Res<bool> {
    Ok(channel_member_ids(c, cid)?.contains(&uid))
}

pub fn channel_json(c: &Connection, cid: i64) -> Res<Value> {
    let (gid, kind, name): (Option<i64>, String, String) = c
        .query_row(
            "SELECT guild_id, kind, name FROM channels WHERE id = ?1",
            params![cid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or(AppError::NotFound)?;
    let mut v = json!({ "id": cid, "guild_id": gid, "kind": kind, "name": name });
    if kind == "group" {
        let owner: Option<i64> = c.query_row(
            "SELECT owner_id FROM channels WHERE id = ?1",
            params![cid],
            |r| r.get(0),
        )?;
        v["owner_id"] = json!(owner);
    }
    if gid.is_none() {
        let mut members = Vec::new();
        for uid in channel_member_ids(c, cid)? {
            members.push(user_json(c, uid)?);
        }
        v["members"] = Value::Array(members);
    }
    Ok(v)
}

pub fn find_dm(c: &Connection, a: i64, b: i64) -> Res<Option<i64>> {
    Ok(c.query_row(
        "SELECT c.id FROM channels c
         WHERE c.kind = 'dm'
           AND (SELECT COUNT(*) FROM channel_members m WHERE m.channel_id = c.id) = 2
           AND EXISTS (SELECT 1 FROM channel_members WHERE channel_id = c.id AND user_id = ?1)
           AND EXISTS (SELECT 1 FROM channel_members WHERE channel_id = c.id AND user_id = ?2)",
        params![a, b],
        |r| r.get(0),
    )
    .optional()?)
}

pub fn create_private_channel(c: &Connection, kind: &str, name: &str, members: &[i64]) -> Res<i64> {
    c.execute(
        "INSERT INTO channels(guild_id, kind, name, created_at) VALUES (NULL, ?1, ?2, ?3)",
        params![kind, name, now_ms()],
    )?;
    let cid = c.last_insert_rowid();
    for m in members {
        c.execute(
            "INSERT OR IGNORE INTO channel_members(channel_id, user_id) VALUES (?1, ?2)",
            params![cid, m],
        )?;
    }
    Ok(cid)
}

pub fn channel_owner(c: &Connection, cid: i64) -> Res<Option<i64>> {
    Ok(c.query_row(
        "SELECT owner_id FROM channels WHERE id = ?1",
        params![cid],
        |r| r.get(0),
    )?)
}

pub fn set_channel_owner(c: &Connection, cid: i64, owner: Option<i64>) -> Res<()> {
    c.execute(
        "UPDATE channels SET owner_id = ?2 WHERE id = ?1",
        params![cid, owner],
    )?;
    Ok(())
}

pub fn add_channel_member(c: &Connection, cid: i64, uid: i64) -> Res<()> {
    c.execute(
        "INSERT OR IGNORE INTO channel_members(channel_id, user_id) VALUES (?1, ?2)",
        params![cid, uid],
    )?;
    Ok(())
}

pub fn remove_channel_member(c: &Connection, cid: i64, uid: i64) -> Res<()> {
    c.execute(
        "DELETE FROM channel_members WHERE channel_id = ?1 AND user_id = ?2",
        params![cid, uid],
    )?;
    Ok(())
}

pub const MAX_PINS: i64 = 50;

pub fn set_pin(c: &Connection, cid: i64, mid: i64, by: i64, pinned: bool) -> Res<()> {
    let in_channel: Option<i64> = c
        .query_row(
            "SELECT 1 FROM messages WHERE id = ?1 AND channel_id = ?2",
            params![mid, cid],
            |r| r.get(0),
        )
        .optional()?;
    if in_channel.is_none() {
        return Err(AppError::NotFound);
    }
    if pinned {
        let n: i64 = c.query_row(
            "SELECT COUNT(*) FROM pins WHERE channel_id = ?1 AND message_id <> ?2",
            params![cid, mid],
            |r| r.get(0),
        )?;
        if n >= MAX_PINS {
            return Err(AppError::BadRequest(format!(
                "a chat can have at most {MAX_PINS} pinned messages"
            )));
        }
        c.execute(
            "INSERT OR REPLACE INTO pins(channel_id, message_id, pinned_by, pinned_at) VALUES (?1, ?2, ?3, ?4)",
            params![cid, mid, by, now_ms()],
        )?;
    } else {
        c.execute(
            "DELETE FROM pins WHERE channel_id = ?1 AND message_id = ?2",
            params![cid, mid],
        )?;
    }
    Ok(())
}

/// Pinned messages, newest pin first.
pub fn list_pins(c: &Connection, cid: i64) -> Res<Vec<Value>> {
    let mut st = c.prepare(
        "SELECT message_id FROM pins WHERE channel_id = ?1 ORDER BY pinned_at DESC, message_id DESC",
    )?;
    let ids: Vec<i64> = st
        .query_map(params![cid], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    ids.into_iter().map(|id| message_json(c, id)).collect()
}

pub fn list_private_channels(c: &Connection, uid: i64) -> Res<Vec<Value>> {
    let mut st = c.prepare(
        "SELECT c.id FROM channels c JOIN channel_members m ON m.channel_id = c.id
         WHERE m.user_id = ?1 ORDER BY c.id",
    )?;
    let ids: Vec<i64> = st
        .query_map(params![uid], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    ids.into_iter().map(|id| channel_json(c, id)).collect()
}

pub fn user_exists(c: &Connection, id: i64) -> Res<bool> {
    Ok(
        c.query_row("SELECT 1 FROM users WHERE id = ?1", params![id], |_| Ok(()))
            .optional()?
            .is_some(),
    )
}

/// Users who share a guild or a private channel with `uid` (excluding `uid`).
pub fn peers(c: &Connection, uid: i64) -> Res<Vec<i64>> {
    let mut st = c.prepare(
        "SELECT user_id FROM guild_members
           WHERE guild_id IN (SELECT guild_id FROM guild_members WHERE user_id = ?1) AND user_id <> ?1
         UNION
         SELECT user_id FROM channel_members
           WHERE channel_id IN (SELECT channel_id FROM channel_members WHERE user_id = ?1) AND user_id <> ?1
         UNION
         SELECT CASE WHEN a = ?1 THEN b ELSE a END FROM friendships
           WHERE status = 'accepted' AND (a = ?1 OR b = ?1)",
    )?;
    let rows = st.query_map(params![uid], |r| r.get(0))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// All channel ids the user can access.
pub fn my_channel_ids(c: &Connection, uid: i64) -> Res<Vec<i64>> {
    let mut st = c.prepare(
        "SELECT id FROM channels WHERE guild_id IN (SELECT guild_id FROM guild_members WHERE user_id = ?1)
         UNION
         SELECT channel_id FROM channel_members WHERE user_id = ?1",
    )?;
    let rows = st.query_map(params![uid], |r| r.get(0))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

// ---------- attachments ----------

pub fn insert_attachment(
    c: &Connection,
    uploader: i64,
    filename: &str,
    mime: &str,
    size: i64,
    stored: &str,
) -> Res<i64> {
    c.execute(
        "INSERT INTO attachments(uploader_id, filename, mime, size, stored_name, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![uploader, filename, mime, size, stored, now_ms()],
    )?;
    Ok(c.last_insert_rowid())
}

pub struct AttachmentRow {
    pub uploader_id: i64,
    pub filename: String,
    pub mime: String,
    pub stored_name: String,
}

pub fn attachment_row(c: &Connection, id: i64) -> Res<Option<AttachmentRow>> {
    Ok(c.query_row(
        "SELECT uploader_id, filename, mime, stored_name FROM attachments WHERE id = ?1",
        params![id],
        |r| {
            Ok(AttachmentRow {
                uploader_id: r.get(0)?,
                filename: r.get(1)?,
                mime: r.get(2)?,
                stored_name: r.get(3)?,
            })
        },
    )
    .optional()?)
}

pub fn can_download(c: &Connection, aid: i64, uid: i64, uploader: i64) -> Res<bool> {
    if uploader == uid {
        return Ok(true);
    }
    let cid: Option<i64> = c
        .query_row(
            "SELECT m.channel_id FROM messages m
             WHERE m.attachment_id = ?1
                OR m.id IN (SELECT message_id FROM message_attachments WHERE attachment_id = ?1)
             LIMIT 1",
            params![aid],
            |r| r.get(0),
        )
        .optional()?;
    match cid {
        Some(cid) => can_access(c, cid, uid),
        None => Ok(false),
    }
}

// ---------- messages ----------

pub const MAX_ATTACHMENTS_PER_MESSAGE: usize = 10;

pub fn insert_message(
    c: &Connection,
    cid: i64,
    author: i64,
    content: &str,
    attachments: &[i64],
    reply_to: Option<i64>,
) -> Res<Value> {
    if let Some(r) = reply_to {
        let same: Option<i64> = c
            .query_row(
                "SELECT 1 FROM messages WHERE id = ?1 AND channel_id = ?2",
                params![r, cid],
                |row| row.get(0),
            )
            .optional()?;
        if same.is_none() {
            return Err(AppError::BadRequest(
                "the message you reply to is not in this chat".into(),
            ));
        }
    }
    let mut ids: Vec<i64> = Vec::new();
    for a in attachments {
        if !ids.contains(a) {
            ids.push(*a);
        }
    }
    if ids.len() > MAX_ATTACHMENTS_PER_MESSAGE {
        return Err(AppError::BadRequest(format!(
            "too many attachments (max {MAX_ATTACHMENTS_PER_MESSAGE})"
        )));
    }
    for &aid in &ids {
        let row = attachment_row(c, aid)?
            .ok_or_else(|| AppError::BadRequest("unknown attachment".into()))?;
        if row.uploader_id != author {
            return Err(AppError::Forbidden);
        }
        let used: i64 = c.query_row(
            "SELECT (SELECT COUNT(*) FROM messages WHERE attachment_id = ?1)
                  + (SELECT COUNT(*) FROM message_attachments WHERE attachment_id = ?1)",
            params![aid],
            |r| r.get(0),
        )?;
        if used > 0 {
            return Err(AppError::BadRequest("attachment already used".into()));
        }
    }
    c.execute(
        "INSERT INTO messages(channel_id, author_id, content, attachment_id, created_at, reply_to)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![cid, author, content, ids.first(), now_ms(), reply_to],
    )?;
    let mid = c.last_insert_rowid();
    for (pos, aid) in ids.iter().enumerate() {
        c.execute(
            "INSERT INTO message_attachments(message_id, attachment_id, pos) VALUES (?1, ?2, ?3)",
            params![mid, aid, pos as i64],
        )?;
    }
    message_json(c, mid)
}

fn attachment_list(c: &Connection, mid: i64, legacy: Option<i64>) -> Res<Vec<Value>> {
    let mut st = c.prepare(
        "SELECT a.id, a.filename, a.mime, a.size
         FROM message_attachments ma JOIN attachments a ON a.id = ma.attachment_id
         WHERE ma.message_id = ?1 ORDER BY ma.pos",
    )?;
    let mut list: Vec<Value> = st
        .query_map(params![mid], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "filename": r.get::<_, String>(1)?,
                "mime": r.get::<_, String>(2)?,
                "size": r.get::<_, i64>(3)?,
            }))
        })?
        .collect::<Result<_, _>>()?;
    // messages written before multi-attachment support only have the single column
    if list.is_empty()
        && let Some(aid) = legacy
        && let Some(row) = attachment_row(c, aid)?
    {
        let size: i64 = c.query_row(
            "SELECT size FROM attachments WHERE id = ?1",
            params![aid],
            |r| r.get(0),
        )?;
        list.push(json!({ "id": aid, "filename": row.filename, "mime": row.mime, "size": size }));
    }
    Ok(list)
}

/// Small quote shown above a reply: who wrote it and the start of the text. A deleted/unknown
/// original still yields `{id, missing: true}` so the client can say so.
fn reply_preview(c: &Connection, rid: i64) -> Res<Value> {
    let row: Option<(String, i64, i64, bool)> = c
        .query_row(
            "SELECT m.content, m.author_id, m.id, m.attachment_id IS NOT NULL FROM messages m WHERE m.id = ?1",
            params![rid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((content, author, id, has_att)) = row else {
        return Ok(json!({ "id": rid, "missing": true }));
    };
    let preview: String = content.chars().take(140).collect();
    Ok(json!({
        "id": id,
        "author": user_json(c, author)?,
        "content": preview,
        "has_attachment": has_att,
    }))
}

pub fn message_json(c: &Connection, id: i64) -> Res<Value> {
    let mut v = c
        .query_row(
            "SELECT m.id, m.channel_id, m.content, m.created_at, u.id, u.username,
                    u.avatar_v, u.nickname, m.attachment_id, m.reply_to
             FROM messages m
             JOIN users u ON u.id = m.author_id
             WHERE m.id = ?1",
            params![id],
            |r| {
                Ok((
                    json!({
                        "id": r.get::<_, i64>(0)?,
                        "channel_id": r.get::<_, i64>(1)?,
                        "content": r.get::<_, String>(2)?,
                        "created_at": r.get::<_, i64>(3)?,
                        "author": user_value(r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?),
                    }),
                    r.get::<_, Option<i64>>(8)?,
                    r.get::<_, Option<i64>>(9)?,
                ))
            },
        )
        .optional()?
        .ok_or(AppError::NotFound)?;
    let list = attachment_list(c, id, v.1)?;
    v.0["attachment"] = list.first().cloned().unwrap_or(Value::Null);
    v.0["attachments"] = Value::Array(list);
    v.0["reply_to"] = match v.2 {
        Some(rid) => reply_preview(c, rid)?,
        None => Value::Null,
    };
    let pinned: Option<i64> = c
        .query_row(
            "SELECT 1 FROM pins WHERE message_id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()?;
    v.0["pinned"] = json!(pinned.is_some());
    Ok(v.0)
}

pub fn list_messages(c: &Connection, cid: i64, before: Option<i64>, limit: i64) -> Res<Vec<Value>> {
    let mut st = c.prepare(
        "SELECT id FROM messages WHERE channel_id = ?1 AND (?2 IS NULL OR id < ?2)
         ORDER BY id DESC LIMIT ?3",
    )?;
    let mut ids: Vec<i64> = st
        .query_map(params![cid, before, limit], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    ids.reverse();
    ids.into_iter().map(|id| message_json(c, id)).collect()
}

// ---------- profiles ----------

pub const CONNECTION_KINDS: [&str; 11] = [
    "twitter",
    "instagram",
    "youtube",
    "twitch",
    "github",
    "tiktok",
    "steam",
    "discord",
    "facebook",
    "reddit",
    "website",
];

pub fn update_profile(
    c: &Connection,
    uid: i64,
    nickname: Option<&str>,
    bio: Option<&str>,
    connections: &Value,
) -> Res<()> {
    c.execute(
        "UPDATE users SET nickname = ?2, bio = ?3, connections = ?4 WHERE id = ?1",
        params![uid, nickname, bio, connections.to_string()],
    )?;
    Ok(())
}

pub fn friendship(c: &Connection, me: i64, other: i64) -> Res<&'static str> {
    let (a, b) = (me.min(other), me.max(other));
    let row: Option<(String, i64)> = c
        .query_row(
            "SELECT status, requester FROM friendships WHERE a = ?1 AND b = ?2",
            params![a, b],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(match row {
        None => "none",
        Some((s, _)) if s == "accepted" => "friends",
        Some((_, req)) if req == me => "pending_out",
        Some(_) => "pending_in",
    })
}

pub fn friend_ids(c: &Connection, uid: i64) -> Res<Vec<i64>> {
    let mut st = c.prepare(
        "SELECT CASE WHEN a = ?1 THEN b ELSE a END FROM friendships
         WHERE status = 'accepted' AND (a = ?1 OR b = ?1)",
    )?;
    let rows = st.query_map(params![uid], |r| r.get(0))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn pending_ids(c: &Connection, uid: i64, incoming: bool) -> Res<Vec<i64>> {
    let mut st = c.prepare(
        "SELECT CASE WHEN a = ?1 THEN b ELSE a END FROM friendships
         WHERE status = 'pending' AND (a = ?1 OR b = ?1)
           AND (CASE WHEN ?2 = 1 THEN requester <> ?1 ELSE requester = ?1 END)",
    )?;
    let rows = st.query_map(params![uid, incoming as i64], |r| r.get(0))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn users_json(c: &Connection, ids: &[i64]) -> Res<Vec<Value>> {
    ids.iter().map(|id| user_json(c, *id)).collect()
}

/// Send a request, or accept at once when the other person already asked us. Returns the new state.
pub fn request_friend(c: &Connection, me: i64, other: i64) -> Res<&'static str> {
    match friendship(c, me, other)? {
        "friends" => return Ok("friends"),
        "pending_out" => return Ok("pending_out"),
        "pending_in" => return accept_friend(c, me, other),
        _ => {}
    }
    let (a, b) = (me.min(other), me.max(other));
    c.execute(
        "INSERT INTO friendships(a, b, requester, status, created_at) VALUES (?1, ?2, ?3, 'pending', ?4)",
        params![a, b, me, now_ms()],
    )?;
    Ok("pending_out")
}

pub fn accept_friend(c: &Connection, me: i64, other: i64) -> Res<&'static str> {
    if friendship(c, me, other)? != "pending_in" {
        return Err(AppError::BadRequest(
            "no friend request from this user".into(),
        ));
    }
    let (a, b) = (me.min(other), me.max(other));
    c.execute(
        "UPDATE friendships SET status = 'accepted' WHERE a = ?1 AND b = ?2",
        params![a, b],
    )?;
    Ok("friends")
}

/// Remove a friend, decline a request or cancel one we sent.
pub fn remove_friend(c: &Connection, me: i64, other: i64) -> Res<()> {
    let (a, b) = (me.min(other), me.max(other));
    c.execute(
        "DELETE FROM friendships WHERE a = ?1 AND b = ?2",
        params![a, b],
    )?;
    Ok(())
}

pub fn mutual_guilds(c: &Connection, a: i64, b: i64) -> Res<Vec<Value>> {
    let mut st = c.prepare(
        "SELECT g.id, g.name FROM guilds g
         JOIN guild_members x ON x.guild_id = g.id AND x.user_id = ?1
         JOIN guild_members y ON y.guild_id = g.id AND y.user_id = ?2
         ORDER BY g.name",
    )?;
    let rows = st.query_map(params![a, b], |r| {
        Ok(json!({ "id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)? }))
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn profile_json(c: &Connection, viewer: i64, target: i64) -> Res<Value> {
    let user = user_json(c, target)?;
    let (bio, connections): (Option<String>, Option<String>) = c.query_row(
        "SELECT bio, connections FROM users WHERE id = ?1",
        params![target],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let connections: Value = connections
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| json!([]));
    let mine: std::collections::HashSet<i64> = friend_ids(c, viewer)?.into_iter().collect();
    let theirs = friend_ids(c, target)?;
    let mutual: Vec<i64> = theirs
        .into_iter()
        .filter(|f| mine.contains(f) && *f != viewer && *f != target)
        .collect();
    Ok(json!({
        "user": user,
        "bio": bio.unwrap_or_default(),
        "connections": connections,
        "mutual_friends": users_json(c, &mutual)?,
        "mutual_guilds": mutual_guilds(c, viewer, target)?,
        "friendship": friendship(c, viewer, target)?,
        "blocked": is_blocked_by(c, viewer, target)?,
    }))
}

// ---------- blocks & reports ----------

pub fn is_blocked_by(c: &Connection, blocker: i64, blocked: i64) -> Res<bool> {
    Ok(c.query_row(
        "SELECT 1 FROM blocks WHERE blocker = ?1 AND blocked = ?2",
        params![blocker, blocked],
        |_| Ok(()),
    )
    .optional()?
    .is_some())
}

/// True when either person has blocked the other.
pub fn blocked_either(c: &Connection, a: i64, b: i64) -> Res<bool> {
    Ok(is_blocked_by(c, a, b)? || is_blocked_by(c, b, a)?)
}

pub fn set_block(c: &Connection, blocker: i64, blocked: i64, on: bool) -> Res<()> {
    if on {
        c.execute(
            "INSERT OR IGNORE INTO blocks(blocker, blocked, created_at) VALUES (?1, ?2, ?3)",
            params![blocker, blocked, now_ms()],
        )?;
        // blocking ends any friendship or pending request
        remove_friend(c, blocker, blocked)?;
    } else {
        c.execute(
            "DELETE FROM blocks WHERE blocker = ?1 AND blocked = ?2",
            params![blocker, blocked],
        )?;
    }
    Ok(())
}

pub fn blocked_ids(c: &Connection, blocker: i64) -> Res<Vec<i64>> {
    let mut st = c.prepare("SELECT blocked FROM blocks WHERE blocker = ?1 ORDER BY created_at")?;
    let rows = st.query_map(params![blocker], |r| r.get(0))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn insert_report(
    c: &Connection,
    reporter: i64,
    reported: i64,
    message_id: Option<i64>,
    reason: &str,
) -> Res<i64> {
    c.execute(
        "INSERT INTO reports(reporter, reported, message_id, reason, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![reporter, reported, message_id, reason, now_ms()],
    )?;
    Ok(c.last_insert_rowid())
}

// ---------- search & passwords ----------

pub fn search_messages(c: &Connection, cid: i64, q: &str, limit: i64) -> Res<Vec<Value>> {
    let escaped = q
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let mut st = c.prepare(
        "SELECT id FROM messages WHERE channel_id = ?1 AND content LIKE ?2 ESCAPE '\\'
         ORDER BY id DESC LIMIT ?3",
    )?;
    let ids: Vec<i64> = st
        .query_map(params![cid, format!("%{escaped}%"), limit], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    ids.into_iter().map(|id| message_json(c, id)).collect()
}

pub fn password_hash(c: &Connection, uid: i64) -> Res<String> {
    Ok(c.query_row(
        "SELECT pass_hash FROM users WHERE id = ?1",
        params![uid],
        |r| r.get(0),
    )?)
}

/// Set a new password and sign out every session except `keep_token` (None = all of them).
pub fn set_password(c: &Connection, uid: i64, hash: &str, keep_token: Option<&str>) -> Res<()> {
    c.execute(
        "UPDATE users SET pass_hash = ?2 WHERE id = ?1",
        params![uid, hash],
    )?;
    c.execute(
        "DELETE FROM sessions WHERE user_id = ?1 AND (?2 IS NULL OR token <> ?2)",
        params![uid, keep_token],
    )?;
    Ok(())
}

// ---------- admin ----------

pub fn admin_users(c: &Connection) -> Res<Vec<Value>> {
    let mut st = c.prepare(
        "SELECT u.id, u.username, u.nickname, u.created_at, u.disabled,
                (SELECT COUNT(*) FROM messages m WHERE m.author_id = u.id),
                (SELECT COUNT(*) FROM guild_members g WHERE g.user_id = u.id)
         FROM users u ORDER BY u.id",
    )?;
    let rows = st.query_map([], |r| {
        Ok(json!({
            "id": r.get::<_, i64>(0)?, "username": r.get::<_, String>(1)?,
            "nickname": r.get::<_, Option<String>>(2)?, "created_at": r.get::<_, i64>(3)?,
            "disabled": r.get::<_, i64>(4)? != 0, "messages": r.get::<_, i64>(5)?,
            "servers": r.get::<_, i64>(6)?,
        }))
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn admin_reports(c: &Connection) -> Res<Vec<Value>> {
    let mut st = c.prepare(
        "SELECT r.id, r.created_at, a.username, b.username, r.message_id, r.reason, r.handled,
                (SELECT content FROM messages m WHERE m.id = r.message_id)
         FROM reports r JOIN users a ON a.id = r.reporter JOIN users b ON b.id = r.reported
         ORDER BY r.id DESC LIMIT 200",
    )?;
    let rows = st.query_map([], |r| {
        Ok(json!({
            "id": r.get::<_, i64>(0)?, "created_at": r.get::<_, i64>(1)?,
            "reporter": r.get::<_, String>(2)?, "reported": r.get::<_, String>(3)?,
            "message_id": r.get::<_, Option<i64>>(4)?, "reason": r.get::<_, String>(5)?,
            "handled": r.get::<_, i64>(6)? != 0, "message": r.get::<_, Option<String>>(7)?,
        }))
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn admin_stats(c: &Connection) -> Res<Value> {
    let n = |sql: &str| -> Res<i64> { Ok(c.query_row(sql, [], |r| r.get(0))?) };
    Ok(json!({
        "users": n("SELECT COUNT(*) FROM users")?,
        "servers": n("SELECT COUNT(*) FROM guilds")?,
        "messages": n("SELECT COUNT(*) FROM messages")?,
        "files": n("SELECT COUNT(*) FROM attachments")?,
        "open_reports": n("SELECT COUNT(*) FROM reports WHERE handled = 0")?,
    }))
}

pub fn admin_set_disabled(c: &Connection, uid: i64, disabled: bool) -> Res<()> {
    let n = c.execute(
        "UPDATE users SET disabled = ?2 WHERE id = ?1",
        params![uid, disabled as i64],
    )?;
    if n == 0 {
        return Err(AppError::NotFound);
    }
    if disabled {
        c.execute("DELETE FROM sessions WHERE user_id = ?1", params![uid])?;
    }
    Ok(())
}

pub fn admin_mark_report(c: &Connection, id: i64) -> Res<()> {
    c.execute("UPDATE reports SET handled = 1 WHERE id = ?1", params![id])?;
    Ok(())
}

/// A consistent copy of the live database (safe while the server is running).
pub fn backup_to(c: &Connection, path: &str) -> Res<()> {
    c.execute("VACUUM INTO ?1", params![path])?;
    Ok(())
}
