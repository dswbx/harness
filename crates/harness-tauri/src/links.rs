//! Outside links open in the default browser, never in a Harness webview. A plain `<a href>` in a
//! chat (or any page) would otherwise replace the main window or the Quick overlay with that page.
//! This guards every webview (main, overlay, popped-out windows, agent HTML frames). On macOS it also
//! sees frame loads, so an App's proxy (`http://localhost:<proxy port>`, ADR 0033) stays in its frame.

use std::sync::Arc;

use harness_core::Harness;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, Url};
use tauri_plugin_opener::OpenerExt;

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("links")
        .on_navigation(|webview, url| {
            let app = webview.app_handle();
            let dev_url = app.config().build.dev_url.clone();
            let is_app = |port| app.try_state::<Arc<Harness>>().is_some_and(|h| h.apps().is_proxy_port(port));
            if !is_outside(url, dev_url.as_ref(), is_app) {
                return true;
            }
            if let Err(e) = webview.app_handle().opener().open_url(url.as_str(), None::<&str>) {
                tracing::warn!("open {url} failed: {e}");
            }
            false
        })
        .build()
}

/// An `http(s)` or `mailto` URL that is not the app itself: not the dev server and not a
/// `*.localhost` custom protocol host (`tauri.localhost`, `harness-frame.localhost`, `ipc.localhost`),
/// and not the proxy of a running App (`is_app` of its port, on `http://localhost` or `127.0.0.1`).
fn is_outside(url: &Url, dev_url: Option<&Url>, is_app: impl Fn(u16) -> bool) -> bool {
    match url.scheme() {
        "mailto" => true,
        "http" | "https" => {
            if dev_url.is_some_and(|d| d.origin() == url.origin()) {
                return false;
            }
            let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
            if url.scheme() == "http" && local && url.port().is_some_and(&is_app) {
                return false;
            }
            !url.host_str().is_some_and(|h| h.ends_with(".localhost"))
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outside(url: &str) -> bool {
        let dev = Url::parse("http://localhost:1420").ok();
        is_outside(&Url::parse(url).expect("url"), dev.as_ref(), |p| p == 41000)
    }

    #[test]
    fn web_pages_are_outside() {
        assert!(outside("https://github.com/x/y"));
        assert!(outside("http://example.com"));
        assert!(outside("mailto:a@b.c"));
        // A user's own dev server is a different app.
        assert!(outside("http://localhost:3000/"));
        assert!(outside("http://127.0.0.1:1420/"));
    }

    #[test]
    fn app_pages_stay() {
        assert!(!outside("http://localhost:1420/?overlay=1"));
        assert!(!outside("tauri://localhost/"));
        assert!(!outside("http://tauri.localhost/"));
        assert!(!outside("http://harness-frame.localhost/x"));
        assert!(!outside("harness-frame://localhost/x"));
        assert!(!outside("about:blank"));
        assert!(!outside("data:text/html,hi"));
        assert!(!outside("blob:tauri://localhost/abc"));
    }

    #[test]
    fn app_proxy_stays() {
        assert!(!outside("http://localhost:41000/"));
        assert!(!outside("http://127.0.0.1:41000/todos?x=1"));
        // Other ports, https and other hosts are still outside.
        assert!(outside("http://localhost:41001/"));
        assert!(outside("https://localhost:41000/"));
        assert!(outside("http://example.com:41000/"));
    }
}
