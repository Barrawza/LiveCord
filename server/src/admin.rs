//! Browser admin page for the person running the server: http://127.0.0.1:8080/admin
//!
//! Only reachable from the server PC itself: the connection must come from a loopback address and
//! must not have passed through a proxy or tunnel (Cloudflare adds forwarding headers). A web page
//! open in your browser cannot drive it either (Origin check + custom header on changes).

use std::net::SocketAddr;

use axum::{
    Json, Router,
    body::Body,
    extract::{ConnectInfo, Path, State},
    http::{HeaderMap, Method, Request, StatusCode, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    db,
    error::{AppError, Res},
    routes::hash_password,
    state::AppState,
};

const PROXY_HEADERS: [&str; 7] = [
    "x-forwarded-for",
    "x-forwarded-host",
    "x-real-ip",
    "forwarded",
    "cf-connecting-ip",
    "cf-ray",
    "via",
];

/// Decide whether a request may use the admin page.
pub fn admin_allowed(peer: Option<SocketAddr>, method: &Method, headers: &HeaderMap) -> bool {
    let Some(peer) = peer else { return false };
    if !peer.ip().is_loopback() {
        return false;
    }
    if PROXY_HEADERS.iter().any(|h| headers.contains_key(*h)) {
        return false;
    }
    // a browser tab on another site sends its own Origin: only our own page is accepted
    if let Some(origin) = headers.get(header::ORIGIN) {
        let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
        let origin = origin
            .to_str()
            .ok()
            .and_then(|o| o.split_once("://").map(|(_, h)| h));
        if host.is_none() || origin != host {
            return false;
        }
    }
    if method != Method::GET && !headers.contains_key("x-livecord-admin") {
        return false;
    }
    true
}

async fn guard(req: Request<Body>, next: Next) -> Response {
    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0);
    if !admin_allowed(peer, req.method(), req.headers()) {
        return (
            StatusCode::FORBIDDEN,
            "The admin page only works on the PC that runs the server (http://127.0.0.1:8080/admin).",
        )
            .into_response();
    }
    next.run(req).await
}

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/admin", get(page))
        .route("/admin/api/overview", get(overview))
        .route("/admin/api/users/{id}/password", post(reset_password))
        .route("/admin/api/users/{id}/disabled", post(set_disabled))
        .route("/admin/api/reports/{id}/handled", post(mark_handled))
        .route("/admin/api/backup", post(backup))
        .route_layer(middleware::from_fn(guard))
        .with_state(state)
}

async fn page() -> Html<&'static str> {
    Html(PAGE)
}

async fn overview(State(st): State<AppState>) -> Res<Json<Value>> {
    Ok(Json(
        st.with_db(|c| {
            Ok(json!({
                "stats": db::admin_stats(c)?,
                "users": db::admin_users(c)?,
                "reports": db::admin_reports(c)?,
            }))
        })
        .await?,
    ))
}

#[derive(Deserialize)]
struct NewPassword {
    password: String,
}

async fn reset_password(
    State(st): State<AppState>,
    Path(id): Path<i64>,
    Json(b): Json<NewPassword>,
) -> Res<Json<Value>> {
    if b.password.chars().count() < 8 || b.password.len() > 256 {
        return Err(AppError::BadRequest(
            "password must be 8-256 characters".into(),
        ));
    }
    let hash = hash_password(b.password).await?;
    st.with_db(move |c| {
        if !db::user_exists(c, id)? {
            return Err(AppError::NotFound);
        }
        // signs the person out everywhere
        db::set_password(c, id, &hash, None)
    })
    .await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Disabled {
    disabled: bool,
}

async fn set_disabled(
    State(st): State<AppState>,
    Path(id): Path<i64>,
    Json(b): Json<Disabled>,
) -> Res<Json<Value>> {
    st.with_db(move |c| db::admin_set_disabled(c, id, b.disabled))
        .await?;
    Ok(Json(json!({ "ok": true })))
}

async fn mark_handled(State(st): State<AppState>, Path(id): Path<i64>) -> Res<Json<Value>> {
    st.with_db(move |c| db::admin_mark_report(c, id)).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Writes a consistent copy of the database into `<data>/backups/`.
async fn backup(State(st): State<AppState>) -> Res<Json<Value>> {
    let dir = st
        .upload_dir
        .parent()
        .map(|p| p.join("backups"))
        .ok_or_else(|| AppError::Internal("no data folder".into()))?;
    tokio::fs::create_dir_all(&dir).await?;
    let stamp = db::now_ms();
    let path = dir.join(format!("livecord-{stamp}.db"));
    let shown = path.display().to_string();
    let p = shown.clone();
    st.with_db(move |c| db::backup_to(c, &p)).await?;
    Ok(Json(json!({ "ok": true, "path": shown })))
}

const PAGE: &str = r##"<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LiveCord admin</title>
<style>
:root{color-scheme:dark light;--bg:#14141d;--card:#1d1d2a;--fg:#ececf5;--mut:#9a9ab0;--acc:#7c70ee;--bad:#e5484d;--ok:#3fb950}
@media(prefers-color-scheme:light){:root{--bg:#f4f4fa;--card:#fff;--fg:#1b1b2a;--mut:#666680}}
body{margin:0;font:15px system-ui,Segoe UI,sans-serif;background:var(--bg);color:var(--fg);padding:24px;max-width:1100px;margin-inline:auto}
h1{margin:0 0 4px}h2{margin:28px 0 10px}p.mut{color:var(--mut);margin:0 0 18px}
.stats{display:flex;gap:12px;flex-wrap:wrap}.stat{background:var(--card);border-radius:12px;padding:12px 18px;min-width:110px}
.stat b{display:block;font-size:22px}table{width:100%;border-collapse:collapse;background:var(--card);border-radius:12px;overflow:hidden}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid #8883}th{color:var(--mut);font-weight:600}
button{background:var(--acc);color:#fff;border:0;border-radius:8px;padding:6px 12px;cursor:pointer;font:inherit}
button.bad{background:var(--bad)}button.ghost{background:#8882;color:var(--fg)}.tag{padding:2px 8px;border-radius:99px;background:#8883;font-size:12px}
.tag.off{background:var(--bad);color:#fff}#msg{position:fixed;right:20px;bottom:20px;background:var(--card);padding:10px 16px;border-radius:10px;box-shadow:0 6px 20px #0006;display:none}
</style></head><body>
<h1>LiveCord admin</h1>
<p class="mut">Only works on this PC. Changes apply immediately; no restart needed.</p>
<div class="stats" id="stats"></div>
<p><button id="backup">Back up the database now</button></p>
<h2>Accounts</h2>
<table><thead><tr><th>ID</th><th>Username</th><th>Nickname</th><th>Joined</th><th>Messages</th><th>Servers</th><th></th></tr></thead><tbody id="users"></tbody></table>
<h2>Reports</h2>
<table><thead><tr><th>When</th><th>Reported</th><th>By</th><th>Reason</th><th>Message</th><th></th></tr></thead><tbody id="reports"></tbody></table>
<div id="msg"></div>
<script>
const H={'content-type':'application/json','x-livecord-admin':'1'};
const $=s=>document.querySelector(s);
const esc=t=>String(t??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function toast(t){const m=$('#msg');m.textContent=t;m.style.display='block';setTimeout(()=>m.style.display='none',3500)}
async function call(path,body){const r=await fetch(path,{method:'POST',headers:H,body:JSON.stringify(body??{})});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||r.status);return j}
async function load(){
  const r=await fetch('/admin/api/overview');const d=await r.json();
  $('#stats').innerHTML=Object.entries(d.stats).map(([k,v])=>`<div class="stat"><b>${v}</b>${k.replace('_',' ')}</div>`).join('');
  $('#users').innerHTML=d.users.map(u=>`<tr><td>${u.id}</td><td>${esc(u.username)} ${u.disabled?'<span class="tag off">disabled</span>':''}</td><td>${esc(u.nickname)}</td><td>${new Date(u.created_at).toLocaleDateString()}</td><td>${u.messages}</td><td>${u.servers}</td>
  <td><button class="ghost" data-pw="${u.id}">Reset password</button> <button class="${u.disabled?'':'bad'}" data-dis="${u.id}" data-on="${u.disabled?0:1}">${u.disabled?'Enable':'Disable'}</button></td></tr>`).join('');
  $('#reports').innerHTML=d.reports.map(x=>`<tr><td>${new Date(x.created_at).toLocaleString()}</td><td>${esc(x.reported)}</td><td>${esc(x.reporter)}</td><td>${esc(x.reason)}</td><td>${esc(x.message)}</td><td>${x.handled?'<span class="tag">handled</span>':`<button class="ghost" data-done="${x.id}">Mark handled</button>`}</td></tr>`).join('')||'<tr><td colspan=6>No reports.</td></tr>';
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b)return;
  try{
    if(b.dataset.pw){const p=prompt('New password for this account (at least 8 characters). They will be signed out everywhere.');if(!p)return;await call(`/admin/api/users/${b.dataset.pw}/password`,{password:p});toast('Password changed')}
    else if(b.dataset.dis){const on=b.dataset.on==='1';if(on&&!confirm('Disable this account? They are signed out and cannot sign in.'))return;await call(`/admin/api/users/${b.dataset.dis}/disabled`,{disabled:on});toast(on?'Account disabled':'Account enabled')}
    else if(b.dataset.done){await call(`/admin/api/reports/${b.dataset.done}/handled`)}
    else if(b.id==='backup'){const r=await call('/admin/api/backup');toast('Saved: '+r.path)}
    else return;
    load();
  }catch(err){toast('Failed: '+err.message)}
});
load();
</script></body></html>"##;
