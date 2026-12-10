//! Microphone access for voice input (ADR 0044). WebKit asks the app before a page gets the mic
//! or camera. Without a handler wry grants every request, so this one decides:
//! - Microphone: only for the app's own windows, and only while voice input is on (the Voice
//!   setting, read at each request, so turning it off takes effect at once).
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

/// Dev override: env `HARNESS_VOICE=1` allows the mic even while the Voice setting is off.
static OVERRIDE: AtomicBool = AtomicBool::new(false);

pub fn init() {
    if std::env::var_os("HARNESS_VOICE").is_some_and(|v| v == "1") {
        OVERRIDE.store(true, Ordering::Relaxed);
    }
}

/// `voice_on`: the Voice setting is on now.
pub fn decide(webview: &str, kind: PermissionKind, voice_on: bool) -> PermissionResponse {
    let allowed = voice_on || OVERRIDE.load(Ordering::Relaxed);
    let response = match kind {
        PermissionKind::Microphone if allowed => PermissionResponse::Allow,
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
        assert!(matches!(decide("main", PermissionKind::Microphone, false), PermissionResponse::Deny));
        assert!(matches!(decide("main", PermissionKind::Microphone, true), PermissionResponse::Allow));
        assert!(matches!(decide("main", PermissionKind::Camera, true), PermissionResponse::Deny));
        assert!(matches!(decide("main", PermissionKind::DisplayCapture, true), PermissionResponse::Deny));
        OVERRIDE.store(true, Ordering::Relaxed);
        assert!(matches!(decide("main", PermissionKind::Microphone, false), PermissionResponse::Allow));
        OVERRIDE.store(false, Ordering::Relaxed);
    }
}
