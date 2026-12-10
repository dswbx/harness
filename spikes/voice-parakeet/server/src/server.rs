//! HTTP + WebSocket transport (axum) on 127.0.0.1.

use crate::models::Models;
use crate::session::{self, Event, Input, SessionCfg, StartOpts};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

#[derive(Clone)]
struct App {
    models: Arc<Models>,
    root: PathBuf,
}

pub async fn serve(models: Arc<Models>, root: PathBuf, port: u16) -> anyhow::Result<()> {
    let app = Router::new()
        .route("/ws", get(ws))
        .route("/api/health", get(health))
        .route("/api/samples", get(samples))
        .route("/api/samples/{name}", get(sample))
        .with_state(App { models, root });
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    eprintln!("[serve] listening on http://127.0.0.1:{port}");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

async fn health(State(app): State<App>) -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true, "models": app.models.info() }))
}

fn sample_names(app: &App) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(app.root.join("samples"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.ends_with(".wav") && !n.starts_with('.'))
        .collect();
    names.sort();
    names
}

async fn samples(State(app): State<App>) -> Json<Vec<String>> {
    Json(sample_names(&app))
}

async fn sample(State(app): State<App>, UrlPath(name): UrlPath<String>) -> Response {
    // Only names that are listed: no path traversal.
    if !sample_names(&app).contains(&name) {
        return (StatusCode::NOT_FOUND, "no such sample").into_response();
    }
    match tokio::fs::read(app.root.join("samples").join(&name)).await {
        Ok(bytes) => ([(header::CONTENT_TYPE, "audio/wav")], bytes).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

async fn ws(State(app): State<App>, up: WebSocketUpgrade) -> Response {
    up.on_upgrade(move |socket| handle(socket, app))
}

async fn handle(mut socket: WebSocket, app: App) {
    eprintln!("[ws] connected");
    let (out_tx, mut out_rx) = unbounded_channel::<Event>();
    let _ = out_tx.send(Event::ready(&app.models));
    let mut cur: Option<UnboundedSender<Input>> = None;
    let mut warned = false;
    let err = |m: String| Event::Error { message: m };

    loop {
        tokio::select! {
            msg = socket.recv() => match msg {
                Some(Ok(Message::Text(t))) => {
                    let v: serde_json::Value = match serde_json::from_str(t.as_str()) {
                        Ok(v) => v,
                        Err(e) => { let _ = out_tx.send(err(format!("bad json: {e}"))); continue; }
                    };
                    match v.get("type").and_then(|t| t.as_str()) {
                        Some("start") => {
                            if let Some(old) = cur.take() {
                                let _ = old.send(Input::Stop);
                            }
                            let opts: StartOpts = match serde_json::from_value(v) {
                                Ok(o) => o,
                                Err(e) => { let _ = out_tx.send(err(format!("bad start: {e}"))); continue; }
                            };
                            eprintln!("[ws] start {opts:?}");
                            let (itx, irx) = unbounded_channel();
                            let cfg = SessionCfg { opts, speed: 1.0, save_dir: Some(app.root.join("recordings")) };
                            tokio::spawn(session::run(app.models.clone(), cfg, irx, out_tx.clone()));
                            cur = Some(itx);
                            warned = false;
                        }
                        Some("stop") => match cur.take() {
                            Some(c) => { let _ = c.send(Input::Stop); }
                            None => { let _ = out_tx.send(err("stop without start".into())); }
                        },
                        other => { let _ = out_tx.send(err(format!("unknown message type {other:?}"))); }
                    }
                }
                Some(Ok(Message::Binary(b))) => match &cur {
                    Some(c) if b.len() % 4 == 0 => {
                        let s: Vec<f32> = b.as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes(*c)).collect();
                        let _ = c.send(Input::Audio(s));
                    }
                    Some(_) => { let _ = out_tx.send(err(format!("binary frame of {} bytes is not f32 PCM", b.len()))); }
                    None if !warned => { warned = true; let _ = out_tx.send(err("audio before start".into())); }
                    None => {}
                },
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                Some(Ok(_)) => {}
            },
            Some(e) = out_rx.recv() => {
                if socket.send(Message::Text(e.json().into())).await.is_err() {
                    break;
                }
            }
        }
    }
    // Dropping `cur` closes the input: the session finalizes and saves on its own.
    eprintln!("[ws] disconnected");
}
