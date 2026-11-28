use std::time::Duration;

use discord_lite_server::{AppState, router};
use futures_util::{SinkExt, StreamExt};
use reqwest::{Client, Method, StatusCode};
use serde_json::{Value, json};
use tokio_tungstenite::{connect_async, tungstenite::Message};

struct Srv {
    base: String,
    http: Client,
    _dir: tempfile::TempDir,
}

async fn spawn() -> Srv {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(None, dir.path().join("uploads")).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(
            listener,
            router(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    Srv {
        base: format!("127.0.0.1:{}", addr.port()),
        http: Client::new(),
        _dir: dir,
    }
}

struct U {
    id: i64,
    token: String,
}

impl Srv {
    async fn call(
        &self,
        m: Method,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut rb = self
            .http
            .request(m, format!("http://{}{}", self.base, path));
        if let Some(t) = token {
            rb = rb.bearer_auth(t);
        }
        if let Some(b) = body {
            rb = rb.json(&b);
        }
        let resp = rb.send().await.unwrap();
        let status = resp.status();
        let v = resp.json::<Value>().await.unwrap_or(Value::Null);
        (status, v)
    }
    async fn register(&self, name: &str) -> U {
        let (s, v) = self
            .call(
                Method::POST,
                "/api/register",
                None,
                Some(json!({"username": name, "password": "password123"})),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "register {name}: {v}");
        U {
            id: v["user"]["id"].as_i64().unwrap(),
            token: v["token"].as_str().unwrap().to_string(),
        }
    }
    async fn ws(&self, u: &U) -> Ws {
        let (ws, _) = connect_async(format!("ws://{}/ws?token={}", self.base, u.token))
            .await
            .unwrap();
        Ws(ws)
    }
    async fn guild(&self, owner: &U, name: &str) -> Value {
        let (s, v) = self
            .call(
                Method::POST,
                "/api/guilds",
                Some(&owner.token),
                Some(json!({"name": name})),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }
    async fn join(&self, owner: &U, guild_id: i64, joiner: &U) {
        let (s, v) = self
            .call(
                Method::POST,
                &format!("/api/guilds/{guild_id}/invite"),
                Some(&owner.token),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::OK);
        let (s, _) = self
            .call(
                Method::POST,
                "/api/guilds/join",
                Some(&joiner.token),
                Some(json!({"code": v["code"]})),
            )
            .await;
        assert_eq!(s, StatusCode::OK);
    }
}

struct Ws(
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
);

impl Ws {
    /// Wait (max 5s) for an event whose "t" equals `kind` and which satisfies `pred`.
    async fn wait<F: Fn(&Value) -> bool>(&mut self, kind: &str, pred: F) -> Value {
        let fut = async {
            loop {
                match self.0.next().await {
                    Some(Ok(Message::Text(t))) => {
                        let v: Value = serde_json::from_str(t.as_str()).unwrap();
                        if v["t"] == kind && pred(&v) {
                            return v;
                        }
                    }
                    Some(Ok(_)) => {}
                    other => panic!("socket ended while waiting for {kind}: {other:?}"),
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(5), fut)
            .await
            .unwrap_or_else(|_| panic!("timed out waiting for event {kind}"))
    }
    /// Assert that no event of `kind` arrives within 400 ms.
    async fn expect_none(&mut self, kind: &str) {
        let fut = async {
            loop {
                if let Some(Ok(Message::Text(t))) = self.0.next().await {
                    let v: Value = serde_json::from_str(t.as_str()).unwrap();
                    if v["t"] == kind {
                        return v;
                    }
                } else {
                    std::future::pending::<()>().await;
                }
            }
        };
        if let Ok(v) = tokio::time::timeout(Duration::from_millis(400), fut).await {
            panic!("unexpected {kind} event: {v}");
        }
    }
    async fn send(&mut self, v: Value) {
        self.0.send(Message::text(v.to_string())).await.unwrap();
    }
}

#[tokio::test]
async fn auth_flow_and_validation() {
    let s = spawn().await;
    let alice = s.register("alice").await;

    // duplicate (case-insensitive)
    let (st, _) = s
        .call(
            Method::POST,
            "/api/register",
            None,
            Some(json!({"username": "ALICE", "password": "password123"})),
        )
        .await;
    assert_eq!(st, StatusCode::CONFLICT);
    // weak password / bad username
    let (st, _) = s
        .call(
            Method::POST,
            "/api/register",
            None,
            Some(json!({"username": "bob", "password": "short"})),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = s
        .call(
            Method::POST,
            "/api/register",
            None,
            Some(json!({"username": "a b", "password": "password123"})),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // login ok / wrong password / unknown user
    let (st, v) = s
        .call(
            Method::POST,
            "/api/login",
            None,
            Some(json!({"username": "alice", "password": "password123"})),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let tok2 = v["token"].as_str().unwrap().to_string();
    let (st, _) = s
        .call(
            Method::POST,
            "/api/login",
            None,
            Some(json!({"username": "alice", "password": "wrongpass1"})),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _) = s
        .call(
            Method::POST,
            "/api/login",
            None,
            Some(json!({"username": "nobody", "password": "password123"})),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // me with valid / invalid / missing token
    let (st, v) = s
        .call(Method::GET, "/api/me", Some(&alice.token), None)
        .await;
    assert_eq!(
        (st, v["username"].as_str()),
        (StatusCode::OK, Some("alice"))
    );
    let (st, _) = s.call(Method::GET, "/api/me", Some("bogus"), None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _) = s.call(Method::GET, "/api/me", None, None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // logout invalidates only that session
    let (st, _) = s.call(Method::POST, "/api/logout", Some(&tok2), None).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = s.call(Method::GET, "/api/me", Some(&tok2), None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _) = s
        .call(Method::GET, "/api/me", Some(&alice.token), None)
        .await;
    assert_eq!(st, StatusCode::OK);

    // user search
    let (st, v) = s
        .call(
            Method::GET,
            "/api/users/search?q=ali",
            Some(&alice.token),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn guilds_channels_invites_and_permissions() {
    let s = spawn().await;
    let (alice, bob, carol) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
    );
    let g = s.guild(&alice, "Team").await;
    let gid = g["id"].as_i64().unwrap();
    let kinds: Vec<&str> = g["channels"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, vec!["text", "voice"]);

    // outsiders cannot view the guild or make invites
    let (st, _) = s
        .call(
            Method::GET,
            &format!("/api/guilds/{gid}"),
            Some(&bob.token),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = s
        .call(
            Method::POST,
            &format!("/api/guilds/{gid}/invite"),
            Some(&bob.token),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = s
        .call(Method::GET, "/api/guilds/9999", Some(&bob.token), None)
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // bad / unknown invite
    let (st, _) = s
        .call(
            Method::POST,
            "/api/guilds/join",
            Some(&bob.token),
            Some(json!({"code": "nope"})),
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    s.join(&alice, gid, &bob).await;
    let (st, v) = s
        .call(
            Method::GET,
            &format!("/api/guilds/{gid}"),
            Some(&bob.token),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["members"].as_array().unwrap().len(), 2);
    let (_, list) = s
        .call(Method::GET, "/api/guilds", Some(&bob.token), None)
        .await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let (_, list) = s
        .call(Method::GET, "/api/guilds", Some(&carol.token), None)
        .await;
    assert_eq!(list.as_array().unwrap().len(), 0);

    // only the owner can create channels; validation applies
    let (st, _) = s
        .call(
            Method::POST,
            &format!("/api/guilds/{gid}/channels"),
            Some(&bob.token),
            Some(json!({"name": "x"})),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, v) = s
        .call(
            Method::POST,
            &format!("/api/guilds/{gid}/channels"),
            Some(&alice.token),
            Some(json!({"name": "random", "kind": "text"})),
        )
        .await;
    assert_eq!((st, v["name"].as_str()), (StatusCode::OK, Some("random")));
    let (st, _) = s
        .call(
            Method::POST,
            &format!("/api/guilds/{gid}/channels"),
            Some(&alice.token),
            Some(json!({"name": "  "})),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = s
        .call(
            Method::POST,
            &format!("/api/guilds/{gid}/channels"),
            Some(&alice.token),
            Some(json!({"name": "dm", "kind": "dm"})),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn messages_history_and_access_control() {
    let s = spawn().await;
    let (alice, bob, carol) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
    );
    let g = s.guild(&alice, "Team").await;
    let gid = g["id"].as_i64().unwrap();
    let text = g["channels"][0]["id"].as_i64().unwrap();
    let voice = g["channels"][1]["id"].as_i64().unwrap();
    s.join(&alice, gid, &bob).await;
    let path = format!("/api/channels/{text}/messages");

    for i in 1..=5 {
        let (st, v) = s
            .call(
                Method::POST,
                &path,
                Some(&alice.token),
                Some(json!({"content": format!("msg {i}")})),
            )
            .await;
        assert_eq!(st, StatusCode::OK, "{v}");
        assert_eq!(v["author"]["username"], "alice");
    }
    // history is ascending and paginates
    let (_, all) = s.call(Method::GET, &path, Some(&bob.token), None).await;
    let contents: Vec<&str> = all
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["content"].as_str().unwrap())
        .collect();
    assert_eq!(contents, vec!["msg 1", "msg 2", "msg 3", "msg 4", "msg 5"]);
    let last_id = all[4]["id"].as_i64().unwrap();
    let (_, page) = s
        .call(
            Method::GET,
            &format!("{path}?before={last_id}&limit=2"),
            Some(&bob.token),
            None,
        )
        .await;
    let contents: Vec<&str> = page
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["content"].as_str().unwrap())
        .collect();
    assert_eq!(contents, vec!["msg 3", "msg 4"]);

    // non-member cannot read or write; unknown channel; unauthenticated
    let (st, _) = s.call(Method::GET, &path, Some(&carol.token), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = s
        .call(
            Method::POST,
            &path,
            Some(&carol.token),
            Some(json!({"content": "hi"})),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = s
        .call(
            Method::POST,
            "/api/channels/9999/messages",
            Some(&alice.token),
            Some(json!({"content": "hi"})),
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = s.call(Method::GET, &path, None, None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // validation: empty, whitespace, too long, voice channel
    for body in [
        json!({"content": ""}),
        json!({"content": "   "}),
        json!({"content": "x".repeat(4001)}),
    ] {
        let (st, _) = s
            .call(Method::POST, &path, Some(&alice.token), Some(body))
            .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }
    let (st, _) = s
        .call(
            Method::POST,
            &format!("/api/channels/{voice}/messages"),
            Some(&alice.token),
            Some(json!({"content": "hi"})),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    // exactly 4000 chars is fine; content is stored as plain data (no HTML interpretation server-side)
    let (st, v) = s
        .call(
            Method::POST,
            &path,
            Some(&alice.token),
            Some(json!({"content": format!("<b>{}</b>", "y".repeat(3993))})),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(v["content"].as_str().unwrap().starts_with("<b>"));
}

#[tokio::test]
async fn direct_messages_and_groups_are_private() {
    let s = spawn().await;
    let (alice, bob, carol, dave) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
        s.register("dave").await,
    );
    let (st, dm) = s
        .call(
            Method::POST,
            "/api/dms",
            Some(&alice.token),
            Some(json!({"user_ids": [bob.id]})),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{dm}");
    assert_eq!(dm["kind"], "dm");
    let dm_id = dm["id"].as_i64().unwrap();
    // idempotent from either side
    let (_, again) = s
        .call(
            Method::POST,
            "/api/dms",
            Some(&bob.token),
            Some(json!({"user_ids": [alice.id]})),
        )
        .await;
    assert_eq!(again["id"].as_i64().unwrap(), dm_id);

    let path = format!("/api/channels/{dm_id}/messages");
    let (st, _) = s
        .call(
            Method::POST,
            &path,
            Some(&alice.token),
            Some(json!({"content": "secret"})),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let (_, h) = s.call(Method::GET, &path, Some(&bob.token), None).await;
    assert_eq!(h.as_array().unwrap().len(), 1);
    let (st, _) = s.call(Method::GET, &path, Some(&carol.token), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // group
    let (st, grp) = s
        .call(
            Method::POST,
            "/api/dms",
            Some(&alice.token),
            Some(json!({"user_ids": [bob.id, carol.id], "name": "Trio"})),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{grp}");
    assert_eq!(
        (grp["kind"].as_str(), grp["name"].as_str()),
        (Some("group"), Some("Trio"))
    );
    assert_eq!(grp["members"].as_array().unwrap().len(), 3);
    let gpath = format!("/api/channels/{}/messages", grp["id"]);
    let (st, _) = s
        .call(
            Method::POST,
            &gpath,
            Some(&carol.token),
            Some(json!({"content": "hello group"})),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = s.call(Method::GET, &gpath, Some(&dave.token), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // listing, self-only and unknown users rejected
    let (_, list) = s
        .call(Method::GET, "/api/dms", Some(&bob.token), None)
        .await;
    assert_eq!(list.as_array().unwrap().len(), 2);
    let (_, list) = s
        .call(Method::GET, "/api/dms", Some(&dave.token), None)
        .await;
    assert_eq!(list.as_array().unwrap().len(), 0);
    let (st, _) = s
        .call(
            Method::POST,
            "/api/dms",
            Some(&alice.token),
            Some(json!({"user_ids": [alice.id]})),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = s
        .call(
            Method::POST,
            "/api/dms",
            Some(&alice.token),
            Some(json!({"user_ids": [99999]})),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn file_upload_attach_download_and_access() {
    let s = spawn().await;
    let (alice, bob, carol) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
    );
    let g = s.guild(&alice, "Team").await;
    let gid = g["id"].as_i64().unwrap();
    let text = g["channels"][0]["id"].as_i64().unwrap();
    s.join(&alice, gid, &bob).await;

    let upload = |token: String, name: &'static str, mime: &'static str, data: Vec<u8>| {
        let url = format!("http://{}/api/upload", s.base);
        let http = s.http.clone();
        async move {
            let part = reqwest::multipart::Part::bytes(data)
                .file_name(name)
                .mime_str(mime)
                .unwrap();
            let form = reqwest::multipart::Form::new().part("file", part);
            let r = http
                .post(url)
                .bearer_auth(token)
                .multipart(form)
                .send()
                .await
                .unwrap();
            (r.status(), r.json::<Value>().await.unwrap_or(Value::Null))
        }
    };

    // image upload, attach, others in the channel can download inline
    let png: Vec<u8> = vec![0x89, b'P', b'N', b'G', 1, 2, 3, 4];
    let (st, att) = upload(alice.token.clone(), "pic.png", "image/png", png.clone()).await;
    assert_eq!(st, StatusCode::OK, "{att}");
    let aid = att["id"].as_i64().unwrap();
    let (st, msg) = s
        .call(
            Method::POST,
            &format!("/api/channels/{text}/messages"),
            Some(&alice.token),
            Some(json!({"content": "look", "attachment_id": aid})),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{msg}");
    assert_eq!(msg["attachment"]["filename"], "pic.png");

    let get = |tok: &str| {
        s.http
            .get(format!("http://{}/api/files/{aid}", s.base))
            .bearer_auth(tok.to_string())
            .send()
    };
    let r = get(&bob.token).await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["content-type"], "image/png");
    assert!(
        r.headers()["content-disposition"]
            .to_str()
            .unwrap()
            .starts_with("inline")
    );
    assert_eq!(r.headers()["x-content-type-options"], "nosniff");
    assert_eq!(r.bytes().await.unwrap().to_vec(), png);
    // query-token auth works (used by <img src>)
    let r = s
        .http
        .get(format!(
            "http://{}/api/files/{aid}?token={}",
            s.base, bob.token
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    // outsiders and anonymous users cannot download
    assert_eq!(
        get(&carol.token).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    let r = s
        .http
        .get(format!("http://{}/api/files/{aid}", s.base))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);

    // an attachment cannot be reused, nor attached by someone else
    let (st, _) = s
        .call(
            Method::POST,
            &format!("/api/channels/{text}/messages"),
            Some(&alice.token),
            Some(json!({"attachment_id": aid})),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (_, att2) = upload(alice.token.clone(), "x.png", "image/png", vec![1, 2, 3]).await;
    let (st, _) = s
        .call(
            Method::POST,
            &format!("/api/channels/{text}/messages"),
            Some(&bob.token),
            Some(json!({"attachment_id": att2["id"]})),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // dangerous types are forced to download, never rendered
    let (st, att3) = upload(
        alice.token.clone(),
        "../../evil.html",
        "text/html",
        b"<script>alert(1)</script>".to_vec(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(att3["mime"], "application/octet-stream");
    assert_eq!(att3["filename"], "evil.html");
    let a3 = att3["id"].as_i64().unwrap();
    let r = s
        .http
        .get(format!("http://{}/api/files/{a3}", s.base))
        .bearer_auth(&alice.token)
        .send()
        .await
        .unwrap();
    assert_eq!(r.headers()["content-type"], "application/octet-stream");
    assert!(
        r.headers()["content-disposition"]
            .to_str()
            .unwrap()
            .starts_with("attachment")
    );

    // empty, oversized and unauthenticated uploads are rejected
    let (st, _) = upload(
        alice.token.clone(),
        "e.bin",
        "application/octet-stream",
        vec![],
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = upload(
        alice.token.clone(),
        "big.bin",
        "application/octet-stream",
        vec![0u8; 25 * 1024 * 1024 + 1],
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = upload("bogus".into(), "a.png", "image/png", vec![1]).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn websocket_realtime_presence_and_typing() {
    let s = spawn().await;
    let (alice, bob, carol) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
    );
    let g = s.guild(&alice, "Team").await;
    let gid = g["id"].as_i64().unwrap();
    let text = g["channels"][0]["id"].as_i64().unwrap();
    s.join(&alice, gid, &bob).await;

    // bad token is refused
    assert!(
        connect_async(format!("ws://{}/ws?token=bogus", s.base))
            .await
            .is_err()
    );
    assert!(connect_async(format!("ws://{}/ws", s.base)).await.is_err());

    let mut wa = s.ws(&alice).await;
    let ready = wa.wait("ready", |_| true).await;
    assert_eq!(ready["user"]["username"], "alice");
    assert_eq!(ready["online"], json!([]));

    // bob connects: alice sees presence online, bob's ready lists alice online
    let mut wb = s.ws(&bob).await;
    let ready_b = wb.wait("ready", |_| true).await;
    assert_eq!(ready_b["online"], json!([alice.id]));
    wa.wait("presence", |v| {
        v["user_id"] == bob.id && v["online"] == true
    })
    .await;

    // carol shares nothing with them: she receives nothing about messages or presence
    let mut wc = s.ws(&carol).await;
    wc.wait("ready", |_| true).await;

    // real-time message delivery to members only
    let (st, _) = s
        .call(
            Method::POST,
            &format!("/api/channels/{text}/messages"),
            Some(&alice.token),
            Some(json!({"content": "hello bob"})),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let ev = wb.wait("message_create", |_| true).await;
    assert_eq!(ev["message"]["content"], "hello bob");
    wa.wait("message_create", |_| true).await; // author's other clients also get it
    wc.expect_none("message_create").await;

    // typing indicator goes to others in the channel, not to the sender or outsiders
    wa.send(json!({"t": "typing", "channel_id": text})).await;
    let ev = wb.wait("typing", |_| true).await;
    assert_eq!(
        (ev["user_id"].as_i64(), ev["channel_id"].as_i64()),
        (Some(alice.id), Some(text))
    );
    wc.expect_none("typing").await;
    wc.send(json!({"t": "typing", "channel_id": text})).await; // carol is not a member: ignored
    wb.expect_none("typing").await;

    // new DM is pushed to both participants
    let (_, dm) = s
        .call(
            Method::POST,
            "/api/dms",
            Some(&alice.token),
            Some(json!({"user_ids": [carol.id]})),
        )
        .await;
    wc.wait("dm_create", |v| v["channel"]["id"] == dm["id"])
        .await;

    // going offline broadcasts presence
    drop(wb);
    wa.wait("presence", |v| {
        v["user_id"] == bob.id && v["online"] == false
    })
    .await;
}

#[tokio::test]
async fn websocket_voice_state_and_signalling() {
    let s = spawn().await;
    let (alice, bob, carol) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
    );
    let g = s.guild(&alice, "Team").await;
    let gid = g["id"].as_i64().unwrap();
    let text = g["channels"][0]["id"].as_i64().unwrap();
    let voice = g["channels"][1]["id"].as_i64().unwrap();
    s.join(&alice, gid, &bob).await;

    let mut wa = s.ws(&alice).await;
    let mut wb = s.ws(&bob).await;
    let mut wc = s.ws(&carol).await;
    for w in [&mut wa, &mut wb, &mut wc] {
        w.wait("ready", |_| true).await;
    }

    // joining a text channel as voice is ignored
    wa.send(json!({"t": "voice_join", "channel_id": text}))
        .await;
    wa.expect_none("voice_state").await;
    // outsiders cannot join
    wc.send(json!({"t": "voice_join", "channel_id": voice}))
        .await;
    wc.expect_none("voice_state").await;

    wa.send(json!({"t": "voice_join", "channel_id": voice}))
        .await;
    let v = wb.wait("voice_state", |_| true).await;
    assert_eq!(v["users"], json!([alice.id]));
    wb.send(json!({"t": "voice_join", "channel_id": voice}))
        .await;
    let v = wa
        .wait("voice_state", |v| v["users"].as_array().unwrap().len() == 2)
        .await;
    assert_eq!(v["users"], json!([alice.id, bob.id]));

    // signalling is relayed between participants (offer/answer/candidate payloads are opaque)
    let offer = json!({"type": "offer", "sdp": "v=0..."});
    wa.send(json!({"t": "voice_signal", "to": bob.id, "data": offer}))
        .await;
    let sig = wb.wait("voice_signal", |_| true).await;
    assert_eq!(
        (sig["from"].as_i64(), &sig["data"]),
        (Some(alice.id), &offer)
    );
    // ...but never to someone outside the call, even a guild member who is not in voice
    wc.send(json!({"t": "voice_signal", "to": alice.id, "data": offer}))
        .await;
    wa.expect_none("voice_signal").await;

    // a late joiner's state shows up in `ready` for new connections
    let mut wb2 = s.ws(&bob).await;
    let ready = wb2.wait("ready", |_| true).await;
    assert_eq!(ready["voice"][voice.to_string()], json!([alice.id, bob.id]));

    // leaving updates everyone; disconnecting also removes the user from the call
    wa.send(json!({"t": "voice_leave"})).await;
    let v = wb
        .wait("voice_state", |v| v["users"].as_array().unwrap().len() == 1)
        .await;
    assert_eq!(v["users"], json!([bob.id]));
    drop(wb);
    drop(wb2);
    let v = wa
        .wait("voice_state", |v| v["users"].as_array().unwrap().is_empty())
        .await;
    assert_eq!(v["channel_id"].as_i64(), Some(voice));
}

#[tokio::test]
async fn presence_is_announced_when_users_start_sharing_a_guild_or_chat() {
    let s = spawn().await;
    let (alice, bob, carol) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
    );
    // Everyone is connected BEFORE they share anything.
    let mut wa = s.ws(&alice).await;
    let mut wb = s.ws(&bob).await;
    let mut wc = s.ws(&carol).await;
    for w in [&mut wa, &mut wb, &mut wc] {
        let ready = w.wait("ready", |_| true).await;
        assert_eq!(ready["online"], json!([]));
    }

    let g = s.guild(&alice, "Team").await;
    let gid = g["id"].as_i64().unwrap();
    s.join(&alice, gid, &bob).await;
    wa.wait("presence", |v| {
        v["user_id"] == bob.id && v["online"] == true
    })
    .await;
    wb.wait("presence", |v| {
        v["user_id"] == alice.id && v["online"] == true
    })
    .await;
    wc.expect_none("presence").await;

    // A DM opens the same visibility between its two participants.
    let (st, _) = s
        .call(
            Method::POST,
            "/api/dms",
            Some(&carol.token),
            Some(json!({"user_ids": [alice.id]})),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    wc.wait("presence", |v| {
        v["user_id"] == alice.id && v["online"] == true
    })
    .await;
    wa.wait("presence", |v| {
        v["user_id"] == carol.id && v["online"] == true
    })
    .await;
}

async fn put_avatar(s: &Srv, token: &str, data: Vec<u8>) -> (StatusCode, Value) {
    let part = reqwest::multipart::Part::bytes(data)
        .file_name("me.png")
        .mime_str("image/png")
        .unwrap();
    let r = s
        .http
        .post(format!("http://{}/api/me/avatar", s.base))
        .bearer_auth(token)
        .multipart(reqwest::multipart::Form::new().part("file", part))
        .send()
        .await
        .unwrap();
    (r.status(), r.json::<Value>().await.unwrap_or(Value::Null))
}

#[tokio::test]
async fn profile_photo_upload_validation_serving_and_live_update() {
    let s = spawn().await;
    let (alice, bob) = (s.register("alice").await, s.register("bob").await);
    let g = s.guild(&alice, "Team").await;
    s.join(&alice, g["id"].as_i64().unwrap(), &bob).await;
    let mut wb = s.ws(&bob).await;
    wb.wait("ready", |_| true).await;

    // a new user has no photo
    let (_, me) = s
        .call(Method::GET, "/api/me", Some(&alice.token), None)
        .await;
    assert!(me["avatar"].is_null());

    // not an image, even though it claims to be a PNG
    let (st, v) = put_avatar(&s, &alice.token, b"<html>not an image</html>".to_vec()).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    // too large
    let mut big = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    big.resize(2 * 1024 * 1024 + 1, 0);
    let (st, _) = put_avatar(&s, &alice.token, big).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    // anonymous
    let (st, _) = put_avatar(
        &s,
        "bogus",
        vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1],
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // valid photo: stored, versioned, announced to people sharing a guild
    let png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 9, 9, 9];
    let (st, v) = put_avatar(&s, &alice.token, png.clone()).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let version = v["avatar"].as_i64().expect("avatar version");
    let ev = wb
        .wait("user_update", |e| e["user"]["id"] == alice.id)
        .await;
    assert_eq!(ev["user"]["avatar"].as_i64(), Some(version));

    // everyone signed in can fetch it, with the right type; the avatar appears in members and messages
    let r = s
        .http
        .get(format!("http://{}/api/users/{}/avatar", s.base, alice.id))
        .bearer_auth(&bob.token)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["content-type"], "image/png");
    assert_eq!(r.bytes().await.unwrap().to_vec(), png);
    let r = s
        .http
        .get(format!(
            "http://{}/api/users/{}/avatar?token={}",
            s.base, alice.id, bob.token
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(
        r.status(),
        StatusCode::OK,
        "images load through ?token= in <img>"
    );
    let (_, gd) = s
        .call(
            Method::GET,
            &format!("/api/guilds/{}", g["id"]),
            Some(&bob.token),
            None,
        )
        .await;
    let a = gd["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == alice.id)
        .unwrap();
    assert_eq!(a["avatar"].as_i64(), Some(version));
    let r = s
        .http
        .get(format!("http://{}/api/users/{}/avatar", s.base, bob.id))
        .bearer_auth(&alice.token)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND, "bob never set a photo");

    // removing it
    let (st, v) = s
        .call(Method::DELETE, "/api/me/avatar", Some(&alice.token), None)
        .await;
    assert_eq!(st, StatusCode::OK);
    assert!(v["avatar"].is_null());
    let ev = wb
        .wait("user_update", |e| e["user"]["avatar"].is_null())
        .await;
    assert_eq!(ev["user"]["id"], alice.id);
    let r = s
        .http
        .get(format!("http://{}/api/users/{}/avatar", s.base, alice.id))
        .bearer_auth(&bob.token)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn calls_in_direct_messages_ring_the_other_person() {
    let s = spawn().await;
    let (alice, bob, carol) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
    );
    let (st, dm) = s
        .call(
            Method::POST,
            "/api/dms",
            Some(&alice.token),
            Some(json!({"user_ids": [bob.id]})),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{dm}");
    let cid = dm["id"].as_i64().unwrap();

    let mut wa = s.ws(&alice).await;
    let mut wb = s.ws(&bob).await;
    let mut wc = s.ws(&carol).await;
    for w in [&mut wa, &mut wb, &mut wc] {
        w.wait("ready", |_| true).await;
    }

    // an outsider cannot join or hear about the call
    wc.send(json!({"t": "voice_join", "channel_id": cid})).await;
    wc.expect_none("voice_state").await;

    // alice starts the call: bob is rung (once), carol hears nothing
    wa.send(json!({"t": "voice_join", "channel_id": cid})).await;
    // (the roster update is sent first, then the ring)
    let v = wb.wait("voice_state", |_| true).await;
    assert_eq!(v["users"], json!([alice.id]));
    let ring = wb.wait("call_ring", |_| true).await;
    assert_eq!(
        (ring["channel_id"].as_i64(), ring["from"].as_i64()),
        (Some(cid), Some(alice.id))
    );
    wc.expect_none("call_ring").await;
    wa.expect_none("call_ring").await;

    // bob answering does not ring anyone again; signalling works inside the DM call
    wb.send(json!({"t": "voice_join", "channel_id": cid})).await;
    wa.wait("voice_state", |v| v["users"].as_array().unwrap().len() == 2)
        .await;
    wa.expect_none("call_ring").await;
    wa.send(json!({"t": "voice_signal", "to": bob.id, "data": {"type": "offer", "sdp": "x"}}))
        .await;
    wb.wait("voice_signal", |v| v["from"] == alice.id).await;
    wa.send(json!({"t": "voice_leave"})).await;
    wb.send(json!({"t": "voice_leave"})).await;

    // a later call rings again (once the room is really empty: the two leaves race otherwise)
    wa.wait("voice_state", |v| v["users"] == json!([])).await;
    wb.send(json!({"t": "voice_join", "channel_id": cid})).await;
    let ring = wa.wait("call_ring", |_| true).await;
    assert_eq!(ring["from"].as_i64(), Some(bob.id));
}

#[tokio::test]
async fn config_and_update_files() {
    let s = spawn().await;
    let (st, v) = s.call(Method::GET, "/api/config", None, None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(v["server_version"].is_string());

    // update files are served without login, only from <data>/updates, never outside it
    let updates = s._dir.path().join("updates");
    std::fs::create_dir_all(&updates).unwrap();
    std::fs::write(updates.join("latest.json"), r#"{"version":"9.9.9"}"#).unwrap();
    std::fs::write(s._dir.path().join("secret.txt"), "secret").unwrap();
    let r = s
        .http
        .get(format!("http://{}/updates/latest.json", s.base))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["content-type"], "application/json");
    assert_eq!(r.json::<Value>().await.unwrap()["version"], "9.9.9");
    for bad in [
        "missing.json",
        "..%2Fsecret.txt",
        "%2e%2e%2fsecret.txt",
        ".hidden",
    ] {
        let r = s
            .http
            .get(format!("http://{}/updates/{bad}", s.base))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::NOT_FOUND, "{bad}");
    }
}

// ---------------------------------------------------------------------------------------------
// v0.3.0: profiles, friends, blocks, reports, search, password, presence, admin, big uploads
// ---------------------------------------------------------------------------------------------

async fn put(s: &Srv, tok: &str, path: &str, body: Value) -> (StatusCode, Value) {
    s.call(Method::PUT, path, Some(tok), Some(body)).await
}
async fn post(s: &Srv, tok: &str, path: &str, body: Value) -> (StatusCode, Value) {
    s.call(Method::POST, path, Some(tok), Some(body)).await
}
async fn get(s: &Srv, tok: &str, path: &str) -> (StatusCode, Value) {
    s.call(Method::GET, path, Some(tok), None).await
}

#[tokio::test]
async fn profile_validation_and_nickname() {
    let s = spawn().await;
    let a = s.register("alice").await;
    let (st, v) = put(
        &s,
        &a.token,
        "/api/me/profile",
        json!({"nickname": "  Ally  ", "bio": "hello there", "connections": [
            {"kind": "twitter", "value": "ally_x"}, {"kind": "website", "value": "https://ally.example"}]}),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (_, p) = get(&s, &a.token, &format!("/api/users/{}/profile", a.id)).await;
    assert_eq!(p["user"]["nickname"], "Ally");
    assert_eq!(p["bio"], "hello there");
    assert_eq!(p["connections"].as_array().unwrap().len(), 2);

    let bad = [
        json!({"nickname": "x".repeat(33)}),
        json!({"bio": "x".repeat(301)}),
        json!({"connections": [{"kind": "myspace", "value": "x"}]}),
        json!({"connections": [{"kind": "twitter", "value": "has space"}]}),
        json!({"connections": [{"kind": "website", "value": "http://insecure.example"}]}),
        json!({"connections": (0..9).map(|i| json!({"kind": "twitter", "value": format!("u{i}")})).collect::<Vec<_>>()}),
    ];
    for b in bad {
        let (st, v) = put(&s, &a.token, "/api/me/profile", b.clone()).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{b} -> {v}");
    }
    // unauthenticated
    let (st, _) = s
        .call(
            Method::GET,
            &format!("/api/users/{}/profile", a.id),
            None,
            None,
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn friends_mutual_friends_and_removal() {
    let s = spawn().await;
    let (a, b, c) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
    );
    let mut wb = s.ws(&b).await;
    wb.wait("ready", |_| true).await;

    // self / unknown
    let (st, _) = post(&s, &a.token, "/api/friends", json!({"user_id": a.id})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = post(&s, &a.token, "/api/friends", json!({"user_id": 9999})).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // alice -> bob request, bob sees it live and accepts
    let (st, v) = post(&s, &a.token, "/api/friends", json!({"user_id": b.id})).await;
    assert_eq!(
        (st, v["friendship"].as_str()),
        (StatusCode::OK, Some("pending_out"))
    );
    let ev = wb.wait("friend_update", |_| true).await;
    assert_eq!(ev["friendship"], "pending_in");
    let (_, l) = get(&s, &b.token, "/api/friends").await;
    assert_eq!(l["incoming"][0]["id"].as_i64(), Some(a.id));
    let (st, v) = post(
        &s,
        &b.token,
        &format!("/api/friends/{}/accept", a.id),
        json!({}),
    )
    .await;
    assert_eq!(
        (st, v["friendship"].as_str()),
        (StatusCode::OK, Some("friends"))
    );

    // carol is friends with both -> mutual friend for alice viewing bob
    for (x, y) in [(&c, &a), (&c, &b)] {
        post(&s, &x.token, "/api/friends", json!({"user_id": y.id})).await;
        post(
            &s,
            &y.token,
            &format!("/api/friends/{}/accept", x.id),
            json!({}),
        )
        .await;
    }
    let (_, p) = get(&s, &a.token, &format!("/api/users/{}/profile", b.id)).await;
    assert_eq!(p["friendship"], "friends");
    assert_eq!(p["mutual_friends"][0]["id"].as_i64(), Some(c.id));

    // removal
    let (st, _) = s
        .call(
            Method::DELETE,
            &format!("/api/friends/{}", b.id),
            Some(&a.token),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let (_, p) = get(&s, &a.token, &format!("/api/users/{}/profile", b.id)).await;
    assert_eq!(p["friendship"], "none");
    // carol is still friends with both of them
    assert_eq!(p["mutual_friends"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn blocking_stops_dms_messages_calls_and_requests() {
    let s = spawn().await;
    let (a, b) = (s.register("alice").await, s.register("bob").await);
    let (st, dm) = post(&s, &a.token, "/api/dms", json!({"user_ids": [b.id]})).await;
    assert_eq!(st, StatusCode::OK);
    let cid = dm["id"].as_i64().unwrap();
    let (st, _) = post(
        &s,
        &a.token,
        &format!("/api/channels/{cid}/messages"),
        json!({"content": "hi"}),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    // bob blocks alice
    let (st, _) = put(&s, &b.token, &format!("/api/blocks/{}", a.id), json!({})).await;
    assert_eq!(st, StatusCode::OK);
    let (_, bl) = get(&s, &b.token, "/api/blocks").await;
    assert_eq!(bl[0].as_i64(), Some(a.id));
    let (st, _) = post(
        &s,
        &a.token,
        &format!("/api/channels/{cid}/messages"),
        json!({"content": "again"}),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = post(&s, &a.token, "/api/friends", json!({"user_id": b.id})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = put(&s, &b.token, &format!("/api/blocks/{}", b.id), json!({})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // no ring for a blocked caller
    let mut wa = s.ws(&a).await;
    let mut wb = s.ws(&b).await;
    wa.wait("ready", |_| true).await;
    wb.wait("ready", |_| true).await;
    wa.send(json!({"t": "voice_join", "channel_id": cid})).await;
    wb.expect_none("call_ring").await;

    // unblock restores messaging
    let (st, _) = s
        .call(
            Method::DELETE,
            &format!("/api/blocks/{}", a.id),
            Some(&b.token),
            None,
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = post(
        &s,
        &a.token,
        &format!("/api/channels/{cid}/messages"),
        json!({"content": "back"}),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn reports_are_validated_and_stored() {
    let s = spawn().await;
    let (a, b) = (s.register("alice").await, s.register("bob").await);
    let (st, _) = post(
        &s,
        &a.token,
        "/api/reports",
        json!({"user_id": b.id, "reason": ""}),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = post(
        &s,
        &a.token,
        "/api/reports",
        json!({"user_id": a.id, "reason": "me"}),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = post(
        &s,
        &a.token,
        "/api/reports",
        json!({"user_id": 4242, "reason": "x"}),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = post(
        &s,
        &a.token,
        "/api/reports",
        json!({"user_id": b.id, "reason": "spam"}),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn password_change_revokes_other_sessions() {
    let s = spawn().await;
    let a = s.register("alice").await;
    let (_, l) = s
        .call(
            Method::POST,
            "/api/login",
            None,
            Some(json!({"username": "alice", "password": "password123"})),
        )
        .await;
    let other = l["token"].as_str().unwrap().to_string();

    let (st, _) = post(
        &s,
        &a.token,
        "/api/me/password",
        json!({"current_password": "nope", "new_password": "newpassword1"}),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = post(
        &s,
        &a.token,
        "/api/me/password",
        json!({"current_password": "password123", "new_password": "short"}),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = post(
        &s,
        &a.token,
        "/api/me/password",
        json!({"current_password": "password123", "new_password": "newpassword1"}),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    assert_eq!(get(&s, &a.token, "/api/me").await.0, StatusCode::OK);
    assert_eq!(get(&s, &other, "/api/me").await.0, StatusCode::UNAUTHORIZED);
    let (st, _) = s
        .call(
            Method::POST,
            "/api/login",
            None,
            Some(json!({"username": "alice", "password": "password123"})),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _) = s
        .call(
            Method::POST,
            "/api/login",
            None,
            Some(json!({"username": "alice", "password": "newpassword1"})),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn message_search_escapes_wildcards_and_checks_access() {
    let s = spawn().await;
    let (a, b) = (s.register("alice").await, s.register("bob").await);
    let g = s.guild(&a, "Team").await;
    let text = g["channels"][0]["id"].as_i64().unwrap();
    for m in ["hello world", "100% sure", "snake_case", "plain"] {
        post(
            &s,
            &a.token,
            &format!("/api/channels/{text}/messages"),
            json!({"content": m}),
        )
        .await;
    }
    let q = |t: &str| format!("/api/channels/{text}/search?q={}", t);
    let (st, v) = get(&s, &a.token, &q("HELLO")).await;
    assert_eq!((st, v.as_array().unwrap().len()), (StatusCode::OK, 1));
    assert_eq!(
        get(&s, &a.token, &q("%25"))
            .await
            .1
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        get(&s, &a.token, &q("_")).await.1.as_array().unwrap().len(),
        1
    );
    assert_eq!(
        get(&s, &a.token, &q("zzz"))
            .await
            .1
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        get(&s, &a.token, &q("%20")).await.0,
        StatusCode::BAD_REQUEST
    );
    // non-member
    assert_eq!(
        get(&s, &b.token, &q("hello")).await.0,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn presence_idle_mobile_activity_and_ping() {
    let s = spawn().await;
    let (a, b) = (s.register("alice").await, s.register("bob").await);
    post(&s, &a.token, "/api/friends", json!({"user_id": b.id})).await;
    post(
        &s,
        &b.token,
        &format!("/api/friends/{}/accept", a.id),
        json!({}),
    )
    .await;

    let mut wb = s.ws(&b).await;
    wb.wait("ready", |_| true).await;
    // alice connects as a phone client
    let (mut wa, _) = {
        let (ws, _) = connect_async(format!(
            "ws://{}/ws?token={}&client=mobile",
            s.base, a.token
        ))
        .await
        .unwrap();
        (Ws(ws), ())
    };
    let p = wb
        .wait("presence", |v| v["user_id"] == a.id && v["online"] == true)
        .await;
    assert_eq!(p["mobile"], true);
    wa.wait("ready", |_| true).await;

    wa.send(json!({"t": "status", "idle": true})).await;
    wb.wait("presence", |v| v["user_id"] == a.id && v["idle"] == true)
        .await;
    wa.send(json!({"t": "activity", "name": "  Minecraft\u{7}  "}))
        .await;
    let p = wb
        .wait("presence", |v| {
            v["user_id"] == a.id && v["activity"] == "Minecraft"
        })
        .await;
    assert_eq!(p["idle"], true);
    wa.send(json!({"t": "activity", "name": null})).await;
    wb.wait("presence", |v| {
        v["user_id"] == a.id && v["activity"].is_null()
    })
    .await;
    wa.send(json!({"t": "status", "idle": false})).await;
    wb.wait("presence", |v| v["user_id"] == a.id && v["idle"] == false)
        .await;

    // ping -> pong echoing the timestamp
    wa.send(json!({"t": "ping", "ts": 12345})).await;
    let pong = wa.wait("pong", |_| true).await;
    assert_eq!(pong["ts"], 12345);
}

#[tokio::test]
async fn admin_page_only_from_the_server_pc() {
    let s = spawn().await;
    let a = s.register("alice").await;
    let url = |p: &str| format!("http://{}{}", s.base, p);

    let r = s.http.get(url("/admin")).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert!(r.text().await.unwrap().contains("LiveCord admin"));

    // through a tunnel / proxy
    let r = s
        .http
        .get(url("/admin"))
        .header("x-forwarded-for", "1.2.3.4")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    let r = s
        .http
        .get(url("/admin/api/overview"))
        .header("cf-connecting-ip", "1.2.3.4")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    // another website in the browser
    let r = s
        .http
        .get(url("/admin/api/overview"))
        .header("origin", "https://evil.example")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    // changes need the custom header
    let body = json!({"password": "brandnewpass"});
    let r = s
        .http
        .post(url(&format!("/admin/api/users/{}/password", a.id)))
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    let r = s
        .http
        .post(url(&format!("/admin/api/users/{}/password", a.id)))
        .header("x-livecord-admin", "1")
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    // old session is gone, new password works
    assert_eq!(
        get(&s, &a.token, "/api/me").await.0,
        StatusCode::UNAUTHORIZED
    );
    let (st, _) = s
        .call(
            Method::POST,
            "/api/login",
            None,
            Some(json!({"username": "alice", "password": "brandnewpass"})),
        )
        .await;
    assert_eq!(st, StatusCode::OK);

    // overview + disable
    let o: Value = s
        .http
        .get(url("/admin/api/overview"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(o["stats"]["users"], 1);
    let r = s
        .http
        .post(url(&format!("/admin/api/users/{}/disabled", a.id)))
        .header("x-livecord-admin", "1")
        .json(&json!({"disabled": true}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let (st, _) = s
        .call(
            Method::POST,
            "/api/login",
            None,
            Some(json!({"username": "alice", "password": "brandnewpass"})),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // backup writes a file
    let r = s
        .http
        .post(url("/admin/api/backup"))
        .header("x-livecord-admin", "1")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let v: Value = r.json().await.unwrap();
    assert!(
        std::fs::metadata(v["path"].as_str().unwrap())
            .unwrap()
            .len()
            > 0
    );
}

#[tokio::test]
async fn large_video_upload_limit_and_range_download() {
    let s = spawn().await;
    let a = s.register("alice").await;
    let g = s.guild(&a, "Team").await;
    let text = g["channels"][0]["id"].as_i64().unwrap();
    let upload = |mime: &'static str, data: Vec<u8>| {
        let url = format!("http://{}/api/upload", s.base);
        let http = s.http.clone();
        let tok = a.token.clone();
        async move {
            let part = reqwest::multipart::Part::bytes(data)
                .file_name("clip.mp4")
                .mime_str(mime)
                .unwrap();
            let r = http
                .post(url)
                .bearer_auth(tok)
                .multipart(reqwest::multipart::Form::new().part("file", part))
                .send()
                .await
                .unwrap();
            (r.status(), r.json::<Value>().await.unwrap_or(Value::Null))
        }
    };
    // 26 MB: over the 25 MB file limit, fine as a video
    let mut mp4 = vec![0u8; 26 * 1024 * 1024];
    mp4[4..8].copy_from_slice(b"ftyp");
    let (st, att) = upload("video/mp4", mp4.clone()).await;
    assert_eq!(st, StatusCode::OK, "{att}");
    assert_eq!(att["mime"], "video/mp4");
    let (st, _) = upload("application/zip", mp4.clone()).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    // a fake "video" is not served inline as video
    let (st, att2) = upload("video/mp4", vec![7u8; 64]).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(att2["mime"], "application/octet-stream");

    // attach + Range
    let aid = att["id"].as_i64().unwrap();
    let (st, _) = post(
        &s,
        &a.token,
        &format!("/api/channels/{text}/messages"),
        json!({"content": "", "attachment_id": aid}),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let url = format!("http://{}/api/files/{aid}", s.base);
    let r = s
        .http
        .get(&url)
        .bearer_auth(&a.token)
        .header("range", "bytes=4-7")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        r.headers()["content-range"].to_str().unwrap(),
        format!("bytes 4-7/{}", mp4.len())
    );
    assert_eq!(&r.bytes().await.unwrap()[..], b"ftyp");
    let r = s
        .http
        .get(&url)
        .bearer_auth(&a.token)
        .header("range", "bytes=999999999-")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    let r = s.http.get(&url).bearer_auth(&a.token).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["accept-ranges"], "bytes");
}

async fn upload_png(s: &Srv, token: &str, name: &str) -> i64 {
    let part = reqwest::multipart::Part::bytes(vec![0x89, b'P', b'N', b'G', 1, 2, 3, 4])
        .file_name(name.to_string())
        .mime_str("image/png")
        .unwrap();
    let r = s
        .http
        .post(format!("http://{}/api/upload", s.base))
        .bearer_auth(token)
        .multipart(reqwest::multipart::Form::new().part("file", part))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    r.json::<Value>().await.unwrap()["id"].as_i64().unwrap()
}

#[tokio::test]
async fn messages_can_carry_several_attachments() {
    let s = spawn().await;
    let (alice, bob, carol) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
    );
    let g = s.guild(&alice, "Team").await;
    let gid = g["id"].as_i64().unwrap();
    let text = g["channels"][0]["id"].as_i64().unwrap();
    s.join(&alice, gid, &bob).await;

    let mut ids = vec![];
    for i in 0..3 {
        ids.push(upload_png(&s, &alice.token, &format!("p{i}.png")).await);
    }
    let path = format!("/api/channels/{text}/messages");
    let (st, msg) = post(&s, &alice.token, &path, json!({"attachment_ids": ids})).await;
    assert_eq!(st, StatusCode::OK, "{msg}");
    let names: Vec<&str> = msg["attachments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["filename"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["p0.png", "p1.png", "p2.png"]);
    // the first one is still exposed as `attachment` for older clients
    assert_eq!(msg["attachment"]["id"], ids[0]);

    // history returns the same list, and every attachment is downloadable by a member
    let (_, hist) = get(&s, &bob.token, &format!("{path}?limit=10")).await;
    assert_eq!(hist[0]["attachments"].as_array().unwrap().len(), 3);
    for id in &ids {
        let r = s
            .http
            .get(format!("http://{}/api/files/{id}", s.base))
            .bearer_auth(&bob.token)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::OK, "file {id}");
        let r = s
            .http
            .get(format!("http://{}/api/files/{id}", s.base))
            .bearer_auth(&carol.token)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN, "outsider file {id}");
    }

    // reuse is refused, someone else's upload is refused, and there is an upper limit
    let (st, _) = post(&s, &alice.token, &path, json!({"attachment_ids": [ids[0]]})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let theirs = upload_png(&s, &bob.token, "b.png").await;
    let (st, _) = post(&s, &alice.token, &path, json!({"attachment_ids": [theirs]})).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let mut many = vec![];
    for i in 0..11 {
        many.push(upload_png(&s, &alice.token, &format!("m{i}.png")).await);
    }
    let (st, _) = post(&s, &alice.token, &path, json!({"attachment_ids": many})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn do_not_disturb_is_part_of_presence() {
    let s = spawn().await;
    let (a, b) = (s.register("alice").await, s.register("bob").await);
    post(&s, &a.token, "/api/friends", json!({"user_id": b.id})).await;
    post(
        &s,
        &b.token,
        &format!("/api/friends/{}/accept", a.id),
        json!({}),
    )
    .await;
    let mut wb = s.ws(&b).await;
    wb.wait("ready", |_| true).await;
    let mut wa = s.ws(&a).await;
    wa.wait("ready", |_| true).await;
    wb.wait("presence", |v| v["user_id"] == a.id && v["online"] == true)
        .await;

    wa.send(json!({"t": "dnd", "on": true})).await;
    let p = wb
        .wait("presence", |v| v["user_id"] == a.id && v["dnd"] == true)
        .await;
    assert_eq!(p["online"], true);
    wa.send(json!({"t": "dnd", "on": false})).await;
    wb.wait("presence", |v| v["user_id"] == a.id && v["dnd"] == false)
        .await;
}

#[tokio::test]
async fn mute_and_deafen_flags_are_shared_with_the_call() {
    let s = spawn().await;
    let (alice, bob) = (s.register("alice").await, s.register("bob").await);
    let g = s.guild(&alice, "Team").await;
    let gid = g["id"].as_i64().unwrap();
    s.join(&alice, gid, &bob).await;
    let (_, ch) = post(
        &s,
        &alice.token,
        &format!("/api/guilds/{gid}/channels"),
        json!({"name": "talk", "kind": "voice"}),
    )
    .await;
    let voice = ch["id"].as_i64().unwrap();

    let mut wa = s.ws(&alice).await;
    wa.wait("ready", |_| true).await;
    let mut wb = s.ws(&bob).await;
    wb.wait("ready", |_| true).await;
    wa.send(json!({"t": "voice_join", "channel_id": voice}))
        .await;
    wb.send(json!({"t": "voice_join", "channel_id": voice}))
        .await;
    wb.wait("voice_state", |v| v["users"].as_array().unwrap().len() == 2)
        .await;

    // flags outside a call are ignored; inside one they reach everyone in the room
    wa.send(json!({"t": "voice_flags", "muted": true, "deafened": false}))
        .await;
    let v = wb
        .wait("voice_state", |v| {
            v["flags"][alice.id.to_string()]["muted"] == true
        })
        .await;
    assert_eq!(v["flags"][alice.id.to_string()]["deafened"], false);

    // a connection that opens later sees them in `ready`
    let mut wb2 = s.ws(&bob).await;
    let ready = wb2.wait("ready", |_| true).await;
    assert_eq!(ready["voice_flags"][alice.id.to_string()]["muted"], true);

    // leaving the call clears them
    wa.send(json!({"t": "voice_leave"})).await;
    let v = wb
        .wait("voice_state", |v| v["users"] == json!([bob.id]))
        .await;
    assert!(v["flags"].get(alice.id.to_string()).is_none());
}

#[tokio::test]
async fn replies_quote_the_original_and_stay_inside_the_chat() {
    let s = spawn().await;
    let (alice, bob) = (s.register("alice").await, s.register("bob").await);
    let g = s.guild(&alice, "Team").await;
    let gid = g["id"].as_i64().unwrap();
    let text = g["channels"][0]["id"].as_i64().unwrap();
    s.join(&alice, gid, &bob).await;
    let g2 = s.guild(&alice, "Other").await;
    let other = g2["channels"][0]["id"].as_i64().unwrap();

    let path = format!("/api/channels/{text}/messages");
    let (_, first) = post(
        &s,
        &alice.token,
        &path,
        json!({"content": "who is up for a game?"}),
    )
    .await;
    let (st, reply) = post(
        &s,
        &bob.token,
        &path,
        json!({"content": "me!", "reply_to": first["id"]}),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{reply}");
    assert_eq!(reply["reply_to"]["id"], first["id"]);
    assert_eq!(reply["reply_to"]["author"]["id"], alice.id);
    assert_eq!(reply["reply_to"]["content"], "who is up for a game?");
    assert!(first["reply_to"].is_null());

    // history carries the quote too
    let (_, hist) = get(&s, &alice.token, &format!("{path}?limit=10")).await;
    assert_eq!(hist[1]["reply_to"]["author"]["id"], alice.id);

    // an id from another chat, or one that does not exist, is refused
    let other_path = format!("/api/channels/{other}/messages");
    let (st, _) = post(
        &s,
        &alice.token,
        &other_path,
        json!({"content": "x", "reply_to": first["id"]}),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = post(
        &s,
        &bob.token,
        &path,
        json!({"content": "x", "reply_to": 99999}),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

async fn send_req(
    s: &Srv,
    method: reqwest::Method,
    token: &str,
    path: &str,
    body: Value,
) -> (StatusCode, Value) {
    let r = s
        .http
        .request(method, format!("http://{}{}", s.base, path))
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .unwrap();
    let st = r.status();
    let v = r.json::<Value>().await.unwrap_or(Value::Null);
    (st, v)
}

#[tokio::test]
async fn group_creator_is_admin_and_can_add_and_kick() {
    let s = spawn().await;
    let (alice, bob, carol, dave) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
        s.register("dave").await,
    );
    let (st, group) = post(
        &s,
        &alice.token,
        "/api/dms",
        json!({"user_ids": [bob.id, carol.id], "name": "crew"}),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(group["owner_id"], alice.id);
    let gid = group["id"].as_i64().unwrap();

    let mut wb = s.ws(&bob).await;
    wb.wait("ready", |_| true).await;
    let mut wd = s.ws(&dave).await;
    wd.wait("ready", |_| true).await;

    // members cannot add or kick
    let members = format!("/api/channels/{gid}/members");
    let (st, _) = send_req(
        &s,
        reqwest::Method::POST,
        &bob.token,
        &members,
        json!({"user_ids": [dave.id]}),
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = send_req(
        &s,
        reqwest::Method::DELETE,
        &bob.token,
        &format!("{members}/{}", carol.id),
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // the admin adds dave: he receives the group, bob the updated list
    let (st, g) = send_req(
        &s,
        reqwest::Method::POST,
        &alice.token,
        &members,
        json!({"user_ids": [dave.id]}),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{g}");
    assert_eq!(g["members"].as_array().unwrap().len(), 4);
    wd.wait("dm_create", |v| v["channel"]["id"] == gid).await;
    wb.wait("channel_update", |v| {
        v["channel"]["members"].as_array().unwrap().len() == 4
    })
    .await;

    // the admin kicks carol: she loses access and is told
    let mut wc = s.ws(&carol).await;
    wc.wait("ready", |_| true).await;
    let (st, g) = send_req(
        &s,
        reqwest::Method::DELETE,
        &alice.token,
        &format!("{members}/{}", carol.id),
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{g}");
    wc.wait("channel_remove", |v| v["channel_id"] == gid).await;
    let (st, _) = get(&s, &carol.token, &format!("/api/channels/{gid}/messages")).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // a member can leave; when the admin leaves, the oldest member takes over
    let (st, g) = send_req(
        &s,
        reqwest::Method::DELETE,
        &alice.token,
        &format!("{members}/{}", alice.id),
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{g}");
    assert_eq!(g["owner_id"], bob.id);

    // DMs are not groups
    let (_, dm) = post(&s, &bob.token, "/api/dms", json!({"user_ids": [dave.id]})).await;
    let (st, _) = send_req(
        &s,
        reqwest::Method::POST,
        &bob.token,
        &format!("/api/channels/{}/members", dm["id"]),
        json!({"user_ids": [carol.id]}),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn messages_can_be_pinned_and_unpinned() {
    let s = spawn().await;
    let (alice, bob, carol) = (
        s.register("alice").await,
        s.register("bob").await,
        s.register("carol").await,
    );
    // in a DM either person can pin
    let (_, dm) = post(&s, &alice.token, "/api/dms", json!({"user_ids": [bob.id]})).await;
    let dmid = dm["id"].as_i64().unwrap();
    let path = format!("/api/channels/{dmid}/messages");
    let (_, m1) = post(
        &s,
        &alice.token,
        &path,
        json!({"content": "address: 12 rue X"}),
    )
    .await;
    let mut wa = s.ws(&alice).await;
    wa.wait("ready", |_| true).await;
    let pin = format!("/api/channels/{dmid}/pins/{}", m1["id"]);
    let (st, p) = send_req(&s, reqwest::Method::PUT, &bob.token, &pin, json!({})).await;
    assert_eq!(st, StatusCode::OK, "{p}");
    assert_eq!(p["pinned"], true);
    wa.wait("pin_update", |v| {
        v["pinned"] == true && v["message"]["id"] == m1["id"]
    })
    .await;
    let (_, list) = get(&s, &alice.token, &format!("/api/channels/{dmid}/pins")).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let (_, hist) = get(&s, &alice.token, &format!("{path}?limit=5")).await;
    assert_eq!(hist[0]["pinned"], true);
    // outsiders cannot see or change them
    let (st, _) = get(&s, &carol.token, &format!("/api/channels/{dmid}/pins")).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = send_req(&s, reqwest::Method::DELETE, &carol.token, &pin, json!({})).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = send_req(&s, reqwest::Method::DELETE, &alice.token, &pin, json!({})).await;
    assert_eq!(st, StatusCode::OK);
    let (_, list) = get(&s, &alice.token, &format!("/api/channels/{dmid}/pins")).await;
    assert!(list.as_array().unwrap().is_empty());

    // in a server only the owner may pin; a message from elsewhere cannot be pinned
    let g = s.guild(&alice, "Team").await;
    let gid = g["id"].as_i64().unwrap();
    let text = g["channels"][0]["id"].as_i64().unwrap();
    s.join(&alice, gid, &bob).await;
    let (_, gm) = post(
        &s,
        &bob.token,
        &format!("/api/channels/{text}/messages"),
        json!({"content": "rules"}),
    )
    .await;
    let gpin = format!("/api/channels/{text}/pins/{}", gm["id"]);
    let (st, _) = send_req(&s, reqwest::Method::PUT, &bob.token, &gpin, json!({})).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = send_req(&s, reqwest::Method::PUT, &alice.token, &gpin, json!({})).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = send_req(
        &s,
        reqwest::Method::PUT,
        &alice.token,
        &format!("/api/channels/{text}/pins/{}", m1["id"]),
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}
