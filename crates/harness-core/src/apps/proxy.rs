//! The reverse proxy in front of a running App (ADR 0033): `http://localhost:<proxy_port>/` shows
//! the App in a panel frame. It forwards requests as they are, adds the bridge script to HTML pages,
//! drops what forbids framing (`X-Frame-Options`, CSP `frame-ancestors`), tunnels upgrades (the dev
//! server's HMR WebSocket) and takes the page's console lines at `/__harness/console`.

use std::convert::Infallible;
use std::sync::Arc;

use bytes::Bytes;
use http::header::{self, HeaderValue};
use http::{Request, Response, StatusCode};
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, BodyStream, Full, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper_util::rt::TokioIo;
use tokio::net::{TcpListener, TcpStream};

use super::App;
use crate::api::AppLogSource;

type Body = BoxBody<Bytes, hyper::Error>;

const BRIDGE: &str = include_str!("bridge.js");
const BRIDGE_PATH: &str = "/__harness/bridge.js";
const CONSOLE_PATH: &str = "/__harness/console";
/// HTML pages larger than this pass through without the bridge.
const MAX_HTML: usize = 8 * 1024 * 1024;
/// Largest console POST; lines per POST.
const MAX_CONSOLE: usize = 256 * 1024;
const MAX_CONSOLE_LINES: usize = 200;

/// Serves connections until the task is aborted; aborting also ends open connections.
pub(super) async fn serve(listener: TcpListener, app: Arc<App>) {
    let mut conns = tokio::task::JoinSet::new();
    loop {
        while conns.try_join_next().is_some() {}
        let Ok((stream, _)) = listener.accept().await else { continue };
        let app = app.clone();
        conns.spawn(async move {
            let svc = hyper::service::service_fn(move |req| handle(app.clone(), req));
            let _ = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), svc).with_upgrades().await;
        });
    }
}

/// TCP to the App's port on loopback: IPv4 first, then IPv6 (a dev server bound to `localhost` may listen only there).
pub(super) async fn connect(port: u16) -> std::io::Result<TcpStream> {
    match TcpStream::connect(("127.0.0.1", port)).await {
        Ok(s) => Ok(s),
        Err(e) => TcpStream::connect(("::1", port)).await.map_err(|_| e),
    }
}

fn full(body: impl Into<Bytes>) -> Body {
    Full::new(body.into()).map_err(|never| match never {}).boxed()
}

fn plain(status: StatusCode, text: String) -> Response<Body> {
    let mut r = Response::new(full(text));
    *r.status_mut() = status;
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    r
}

async fn handle(app: Arc<App>, req: Request<Incoming>) -> Result<Response<Body>, Infallible> {
    let path = req.uri().path();
    if path == BRIDGE_PATH {
        let mut r = Response::new(full(BRIDGE));
        r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/javascript; charset=utf-8"));
        r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return Ok(r);
    }
    if path == CONSOLE_PATH && req.method() == http::Method::POST {
        console(&app, req).await;
        return Ok(plain(StatusCode::NO_CONTENT, String::new()));
    }
    Ok(match forward(&app, req).await {
        Ok(r) => r,
        Err(e) => plain(StatusCode::BAD_GATEWAY, format!("The app does not answer: {e:#}")),
    })
}

/// `[{level, text}]` from the bridge script into the App's log.
async fn console(app: &App, req: Request<Incoming>) {
    let Ok(body) = http_body_util::Limited::new(req.into_body(), MAX_CONSOLE).collect().await else { return };
    let Ok(lines) = serde_json::from_slice::<Vec<serde_json::Value>>(&body.to_bytes()) else { return };
    for l in lines.iter().take(MAX_CONSOLE_LINES) {
        let level = l.get("level").and_then(|v| v.as_str()).unwrap_or("log");
        let text = l.get("text").and_then(|v| v.as_str()).unwrap_or_default();
        app.log(AppLogSource::Console, &format!("{level}: {text}"));
    }
}

fn is_upgrade(req: &Request<Incoming>) -> bool {
    req.headers().get(header::CONNECTION).and_then(|v| v.to_str().ok()).is_some_and(|v| v.to_ascii_lowercase().contains("upgrade"))
        && req.headers().contains_key(header::UPGRADE)
}

async fn forward(app: &App, mut req: Request<Incoming>) -> anyhow::Result<Response<Body>> {
    let port = app.app_port().ok_or_else(|| anyhow::anyhow!("it has no port"))?;
    let stream = connect(port).await.map_err(|e| anyhow::anyhow!("nothing listens on port {port} ({e})"))?;
    let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
    tokio::spawn(conn.with_upgrades());
    let upgrade = is_upgrade(&req).then(|| hyper::upgrade::on(&mut req));
    let head = req.method() == http::Method::HEAD;
    let (mut parts, body) = req.into_parts();
    parts.uri = parts.uri.path_and_query().map_or_else(|| "/".to_owned(), ToString::to_string).parse()?;
    parts.version = http::Version::HTTP_11;
    let app_host = format!("localhost:{port}");
    parts.headers.insert(header::HOST, HeaderValue::from_str(&app_host)?);
    // The page must be readable to add the bridge.
    parts.headers.insert(header::ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    // Dev servers check the Origin of WebSocket and API calls against their own.
    if parts.headers.contains_key(header::ORIGIN) {
        parts.headers.insert(header::ORIGIN, HeaderValue::from_str(&format!("http://{app_host}"))?);
    }
    let mut resp = sender.send_request(Request::from_parts(parts, body)).await?;
    fix_headers(resp.headers_mut(), port, app.proxy_port());
    if resp.status() == StatusCode::SWITCHING_PROTOCOLS
        && let Some(server) = upgrade
    {
        let client = hyper::upgrade::on(&mut resp);
        tokio::spawn(async move {
            let (Ok(a), Ok(b)) = tokio::join!(server, client) else { return };
            let _ = tokio::io::copy_bidirectional(&mut TokioIo::new(a), &mut TokioIo::new(b)).await;
        });
        let (parts, _) = resp.into_parts();
        return Ok(Response::from_parts(parts, full(Bytes::new())));
    }
    let html = !head && is_plain_html(resp.headers());
    let (mut parts, body) = resp.into_parts();
    if !html || parts.headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()?.parse::<usize>().ok()).is_some_and(|n| n > MAX_HTML) {
        return Ok(Response::from_parts(parts, body.boxed()));
    }
    // Buffer the page; past the cap it streams on unchanged.
    let mut buf = Vec::new();
    let mut body = body;
    while let Some(frame) = body.frame().await {
        let frame = frame?;
        if let Some(data) = frame.data_ref() {
            buf.extend_from_slice(data);
        }
        if buf.len() > MAX_HTML {
            let head = futures_util::stream::once(async move { Ok::<_, hyper::Error>(Frame::data(Bytes::from(buf))) });
            let rest = futures_util::StreamExt::chain(head, BodyStream::new(body));
            return Ok(Response::from_parts(parts, StreamBody::new(rest).boxed()));
        }
    }
    parts.headers.remove(header::CONTENT_LENGTH);
    Ok(Response::from_parts(parts, full(inject(&buf))))
}

/// `text/html` that is not compressed.
fn is_plain_html(h: &http::HeaderMap) -> bool {
    let ct = h.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or_default().to_ascii_lowercase();
    let enc = h.get(header::CONTENT_ENCODING).and_then(|v| v.to_str().ok()).unwrap_or("identity");
    ct.starts_with("text/html") && enc.eq_ignore_ascii_case("identity")
}

/// Drops `X-Frame-Options` and CSP `frame-ancestors`; a redirect to the App's own port goes to the proxy.
fn fix_headers(h: &mut http::HeaderMap, app_port: u16, proxy_port: Option<u16>) {
    h.remove("x-frame-options");
    for name in ["content-security-policy", "content-security-policy-report-only"] {
        let kept: Vec<String> = h
            .get_all(name)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .map(|csp| csp.split(';').filter(|d| !d.trim().to_ascii_lowercase().starts_with("frame-ancestors")).map(str::trim).collect::<Vec<_>>().join("; "))
            .filter(|csp| !csp.trim().is_empty())
            .collect();
        h.remove(name);
        for csp in kept {
            if let Ok(v) = HeaderValue::from_str(&csp) {
                h.append(name, v);
            }
        }
    }
    if let (Some(proxy), Some(loc)) = (proxy_port, h.get(header::LOCATION).and_then(|v| v.to_str().ok())) {
        let mut moved = loc.to_owned();
        for host in ["localhost", "127.0.0.1"] {
            moved = moved.replace(&format!("//{host}:{app_port}"), &format!("//localhost:{proxy}"));
        }
        if let Ok(v) = HeaderValue::from_str(&moved) {
            h.insert(header::LOCATION, v);
        }
    }
}

/// Adds the bridge script after `<head ...>`, else after `<html ...>` or the doctype, else first.
fn inject(page: &[u8]) -> Vec<u8> {
    let tag = format!("<script src=\"{BRIDGE_PATH}\"></script>");
    let lower = page.to_ascii_lowercase();
    let after = |name: &[u8]| -> Option<usize> {
        let mut from = 0;
        while let Some(i) = find(&lower[from..], name).map(|i| i + from) {
            let next = lower.get(i + name.len()).copied();
            if matches!(next, Some(b'>' | b' ' | b'\t' | b'\n' | b'\r')) {
                return find(&lower[i..], b">").map(|j| i + j + 1);
            }
            from = i + name.len();
        }
        None
    };
    let at = after(b"<head").or_else(|| after(b"<html")).or_else(|| after(b"<!doctype")).unwrap_or(0);
    let mut out = Vec::with_capacity(page.len() + tag.len());
    out.extend_from_slice(&page[..at]);
    out.extend_from_slice(tag.as_bytes());
    out.extend_from_slice(&page[at..]);
    out
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(page: &str) -> String {
        String::from_utf8(inject(page.as_bytes())).unwrap_or_default()
    }

    #[test]
    fn injects_after_head_not_header() {
        let tag = format!("<script src=\"{BRIDGE_PATH}\"></script>");
        assert_eq!(s("<!DOCTYPE html><html><HEAD lang=x><title>a</title>"), format!("<!DOCTYPE html><html><HEAD lang=x>{tag}<title>a</title>"));
        assert_eq!(s("<header>x</header>"), format!("{tag}<header>x</header>"));
        assert_eq!(s("<!doctype html>\n<body>"), format!("<!doctype html>{tag}\n<body>"));
        assert_eq!(s("<html lang=en><body>"), format!("<html lang=en>{tag}<body>"));
    }

    #[test]
    fn drops_framing_rules_and_moves_redirects() {
        let mut h = http::HeaderMap::new();
        h.insert("x-frame-options", HeaderValue::from_static("DENY"));
        h.insert("content-security-policy", HeaderValue::from_static("default-src 'self'; frame-ancestors 'none'"));
        h.append("content-security-policy", HeaderValue::from_static("frame-ancestors 'self'"));
        h.insert(header::LOCATION, HeaderValue::from_static("http://localhost:5173/login"));
        fix_headers(&mut h, 5173, Some(40001));
        assert!(!h.contains_key("x-frame-options"));
        assert_eq!(h.get_all("content-security-policy").iter().collect::<Vec<_>>(), [HeaderValue::from_static("default-src 'self'")]);
        assert_eq!(h[header::LOCATION], "http://localhost:40001/login");
    }
}
