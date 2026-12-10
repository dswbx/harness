//! Microphone access for voice input (ADR 0044, in progress). WebKit asks the app before a page
//! gets the mic or camera. Without a handler wry grants every request, so this one decides:
//! - Microphone: only for the app's own windows, and only while voice input is on.
//! - Everything else (camera, screen, ...): denied. Harness has no use for it.
//!
//! WebKit does not tell the handler which frame asked. Html frames and App iframes are
//! cross-origin and have no `allow="microphone"`, so the default Permissions Policy already blocks
//! them before this handler runs. Html frames also send `Permissions-Policy: microphone=()`.
//!
//! macOS asks the user once more (TCC, `NSMicrophoneUsageDescription` in Info.plist). A signed
//! build also needs the `com.apple.security.device.audio-input` entitlement.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::webview::{PermissionKind, PermissionResponse};

/// On while voice input is on. Until the Voice setting exists, env `HARNESS_VOICE=1` turns it on.
static ALLOWED: AtomicBool = AtomicBool::new(false);

pub fn init() {
    if std::env::var_os("HARNESS_VOICE").is_some_and(|v| v == "1") {
        set_allowed(true);
    }
}

pub fn set_allowed(on: bool) {
    ALLOWED.store(on, Ordering::Relaxed);
}

pub fn decide(webview: &str, kind: PermissionKind) -> PermissionResponse {
    let response = match kind {
        PermissionKind::Microphone if ALLOWED.load(Ordering::Relaxed) => PermissionResponse::Allow,
        _ => PermissionResponse::Deny,
    };
    tracing::info!(webview, ?kind, ?response, "media permission");
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_mic_and_only_while_on() {
        set_allowed(false);
        assert!(matches!(decide("main", PermissionKind::Microphone), PermissionResponse::Deny));
        set_allowed(true);
        assert!(matches!(decide("main", PermissionKind::Microphone), PermissionResponse::Allow));
        assert!(matches!(decide("main", PermissionKind::Camera), PermissionResponse::Deny));
        assert!(matches!(decide("main", PermissionKind::DisplayCapture), PermissionResponse::Deny));
        set_allowed(false);
    }
}
