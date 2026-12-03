//! The reverse proxy in front of a running App (ADR 0035): `http://localhost:<proxy_port>/` shows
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

/// What each request of one proxy needs: the App, the proxy's own port, and a receiver that
/// closes when the proxy ends (WebSocket tunnels end with it).
#[derive(Clone)]
struct Ctx {
    app: Arc<App>,
    port: u16,
    alive: tokio::sync::watch::Receiver<()>,
}

/// Serves connections until the task is aborted; aborting also ends open connections and tunnels.
pub(super) async fn serve(listener: TcpListener, app: Arc<App>) {
    let Ok(port) = listener.local_addr().map(|a| a.port()) else { return };
    // Dropped with this task: every tunnel waits on it.
    let (_alive, rx) = tokio::sync::watch::channel(());
    let cx = Ctx { app, port, alive: rx };
    let mut conns = tokio::task::JoinSet::new();
    loop {
        while conns.try_join_next().is_some() {}
        let stream = match listener.accept().await {
            Ok((stream, _)) => stream,
            Err(_) => {
                // Out of file descriptors and the like: do not spin.
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                continue;
            }
        };
        let cx = cx.clone();
        conns.spawn(async move {
            let svc = hyper::service::service_fn(move |req| handle(cx.clone(), req));
            let _ = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), svc).with_upgrades().await;
        });
    }
}

/// Whether `host` (a `Host` header) names this proxy on loopback; anything else may be a
/// DNS-rebinding page.
fn own_host(host: &str, port: u16) -> bool {
    let Some((name, p)) = host.rsplit_once(':') else { return false };
    p.parse::<u16>().ok() == Some(port)
        && p.bytes().all(|b| b.is_ascii_digit())
        && ["localhost", "127.0.0.1", "[::1]"].iter().any(|n| name.eq_ignore_ascii_case(n))
}

/// Whether `origin` is the proxy's own origin (a page it served).
fn own_origin(origin: &str, port: u16) -> bool {
    origin.strip_prefix("http://").is_some_and(|host| own_host(host, port))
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

async fn handle(cx: Ctx, req: Request<Incoming>) -> Result<Response<Body>, Infallible> {
    let host = req.headers().get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or_default();
    if !own_host(host, cx.port) {
        return Ok(plain(StatusCode::FORBIDDEN, "unknown host".to_owned()));
    }
    let foreign = req.headers().get(header::ORIGIN).is_some_and(|o| o.to_str().map_or(true, |o| !own_origin(o, cx.port)));
    let app = &cx.app;
    let path = req.uri().path();
    if path == BRIDGE_PATH {
        let mut r = Response::new(full(BRIDGE));
        r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/javascript; charset=utf-8"));
        r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return Ok(r);
    }
    if path == CONSOLE_PATH && req.method() == http::Method::POST {
        if foreign {
            // Read the body first: closing with unread bytes resets the connection before the answer.
            let _ = http_body_util::Limited::new(req.into_body(), MAX_CONSOLE).collect().await;
            return Ok(plain(StatusCode::FORBIDDEN, "foreign origin".to_owned()));
        }
        console(app, req).await;
        return Ok(plain(StatusCode::NO_CONTENT, String::new()));
    }
    Ok(match forward(&cx, req).await {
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

async fn forward(cx: &Ctx, mut req: Request<Incoming>) -> anyhow::Result<Response<Body>> {
    let app = &cx.app;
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
    // Dev servers check the Origin of WebSocket and API calls against their own: the proxy's own
    // origin becomes the App's; any other origin goes on as it is, for the dev server to judge.
    if parts.headers.get(header::ORIGIN).and_then(|o| o.to_str().ok()).is_some_and(|o| own_origin(o, cx.port)) {
        parts.headers.insert(header::ORIGIN, HeaderValue::from_str(&format!("http://{app_host}"))?);
    }
    let mut resp = sender.send_request(Request::from_parts(parts, body)).await?;
    fix_headers(resp.headers_mut(), port, Some(cx.port));
    if resp.status() == StatusCode::SWITCHING_PROTOCOLS
        && let Some(server) = upgrade
    {
        let client = hyper::upgrade::on(&mut resp);
        let mut alive = cx.alive.clone();
        tokio::spawn(async move {
            let tunnel = async {
                let (Ok(a), Ok(b)) = tokio::join!(server, client) else { return };
                let _ = tokio::io::copy_bidirectional(&mut TokioIo::new(a), &mut TokioIo::new(b)).await;
            };
            // `changed` fails once the proxy task is gone: the tunnel ends with it.
            tokio::select! {
                () = tunnel => {}
                _ = alive.changed() => {}
            }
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
    if let (Some(proxy), Some(loc)) = (proxy_port, h.get(header::LOCATION).and_then(|v| v.to_str().ok()))
        && let Some(moved) = moved_location(loc, app_port, proxy)
        && let Ok(v) = HeaderValue::from_str(&moved)
    {
        h.insert(header::LOCATION, v);
    }
}

/// `http://localhost:<app_port>/x` (or `127.0.0.1`, `[::1]`, or scheme-relative `//...`) as the
/// same place on the proxy; `None` for any other host or port.
fn moved_location(loc: &str, app_port: u16, proxy: u16) -> Option<String> {
    let (scheme, rest) = match loc.get(..7) {
        Some(s) if s.eq_ignore_ascii_case("http://") => (&loc[..7], &loc[7..]),
        _ => ("//", loc.strip_prefix("//")?),
    };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (host, port) = rest[..end].rsplit_once(':')?;
    let local = ["localhost", "127.0.0.1", "[::1]"].iter().any(|n| host.eq_ignore_ascii_case(n));
    (local && port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().ok() == Some(app_port))
        .then(|| format!("{scheme}localhost:{proxy}{}", &rest[end..]))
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

    #[test]
    fn moves_only_redirects_to_the_exact_app_port() {
        let m = |loc| moved_location(loc, 3000, 40001);
        assert_eq!(m("http://localhost:3000/a?b#c").as_deref(), Some("http://localhost:40001/a?b#c"));
        assert_eq!(m("http://127.0.0.1:3000").as_deref(), Some("http://localhost:40001"));
        assert_eq!(m("//localhost:3000/x").as_deref(), Some("//localhost:40001/x"));
        assert_eq!(m("http://localhost:30001/x"), None);
        assert_eq!(m("http://localhost:300/x"), None);
        assert_eq!(m("http://evil.test:3000/x"), None);
        assert_eq!(m("http://localhost.evil.test:3000/x"), None);
        assert_eq!(m("http://user@localhost:3000/x"), None);
        assert_eq!(m("/login"), None);
        assert_eq!(m("https://example.test/?next=http://localhost:3000/"), None);
    }

    #[test]
    fn only_its_own_host_and_origin() {
        assert!(own_host("localhost:40001", 40001) && own_host("127.0.0.1:40001", 40001) && own_host("[::1]:40001", 40001));
        assert!(
            !own_host("evil.test:40001", 40001) && !own_host("localhost:40002", 40001) && !own_host("localhost", 40001) && !own_host("localhost:+40001", 40001)
        );
        assert!(own_origin("http://localhost:40001", 40001));
        assert!(!own_origin("https://localhost:40001", 40001) && !own_origin("http://evil.test:40001", 40001) && !own_origin("null", 40001));
    }
}
