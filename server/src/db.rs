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
    Ok(())
}

/// Public JSON shape of a user. `avatar` is a version number (null = no photo) used for cache busting.
pub fn user_value(id: i64, username: String, avatar: Option<i64>) -> Value {
    json!({ "id": id, "username": username, "avatar": avatar })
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
        "SELECT id, pass_hash FROM users WHERE username = ?1",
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
        "SELECT user_id FROM sessions WHERE token = ?1",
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
        "SELECT id, username, avatar_v FROM users WHERE id = ?1",
        params![id],
        |r| Ok(user_value(r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()?
    .ok_or(AppError::NotFound)
}

pub fn search_users(c: &Connection, q: &str, limit: i64) -> Res<Vec<Value>> {
    let pattern = format!("%{}%", q.replace(['%', '_'], ""));
    let mut st = c.prepare(
        "SELECT id, username, avatar_v FROM users WHERE username LIKE ?1 ORDER BY username LIMIT ?2",
    )?;
    let rows = st.query_map(params![pattern, limit], |r| {
        Ok(user_value(r.get(0)?, r.get(1)?, r.get(2)?))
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
           WHERE channel_id IN (SELECT channel_id FROM channel_members WHERE user_id = ?1) AND user_id <> ?1",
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
            "SELECT channel_id FROM messages WHERE attachment_id = ?1",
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

pub fn insert_message(
    c: &Connection,
    cid: i64,
    author: i64,
    content: &str,
    attachment: Option<i64>,
) -> Res<Value> {
    if let Some(aid) = attachment {
        let row = attachment_row(c, aid)?
            .ok_or_else(|| AppError::BadRequest("unknown attachment".into()))?;
        if row.uploader_id != author {
            return Err(AppError::Forbidden);
        }
        let used: i64 = c.query_row(
            "SELECT COUNT(*) FROM messages WHERE attachment_id = ?1",
            params![aid],
            |r| r.get(0),
        )?;
        if used > 0 {
            return Err(AppError::BadRequest("attachment already used".into()));
        }
    }
    c.execute(
        "INSERT INTO messages(channel_id, author_id, content, attachment_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![cid, author, content, attachment, now_ms()],
    )?;
    message_json(c, c.last_insert_rowid())
}

pub fn message_json(c: &Connection, id: i64) -> Res<Value> {
    c.query_row(
        "SELECT m.id, m.channel_id, m.content, m.created_at, u.id, u.username,
                a.id, a.filename, a.mime, a.size, u.avatar_v
         FROM messages m
         JOIN users u ON u.id = m.author_id
         LEFT JOIN attachments a ON a.id = m.attachment_id
         WHERE m.id = ?1",
        params![id],
        |r| {
            let attachment = match r.get::<_, Option<i64>>(6)? {
                Some(aid) => json!({
                    "id": aid,
                    "filename": r.get::<_, String>(7)?,
                    "mime": r.get::<_, String>(8)?,
                    "size": r.get::<_, i64>(9)?,
                }),
                None => Value::Null,
            };
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "channel_id": r.get::<_, i64>(1)?,
                "content": r.get::<_, String>(2)?,
                "created_at": r.get::<_, i64>(3)?,
                "author": user_value(r.get(4)?, r.get(5)?, r.get(10)?),
                "attachment": attachment,
            }))
        },
    )
    .optional()?
    .ok_or(AppError::NotFound)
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
