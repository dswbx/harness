//! Voice input (ADR 0044): the downloads (`install`), the `harness-voice` child process
//! (`helper`), one recording and its Voice Bundle (`bundle`), and audio retention (`retention`).
//! The host follows the Voice setting and routes Commands here (`host/voice.rs`).
//!
//! Flow: the webview captures the mic and sends s16le audio (`Harness::voice_audio`). The core
//! appends it to `audio.wav` and passes it to the helper. The helper answers with decisions; each
//! one goes to `decisions.jsonl` and, as live text, to the recording's channel (never the Session
//! Log). At `VoiceStop` the core merges words and UI actions into `timeline.md` and logs one
//! `VoiceRecorded` Event.

pub mod bundle;
pub mod helper;
pub mod install;
pub mod retention;

pub use bundle::VoiceSink;
