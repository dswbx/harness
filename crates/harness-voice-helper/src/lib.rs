//! The `harness-voice` helper: speech to text with Parakeet TDT v3 and Silero VAD (ONNX
//! Runtime). Harness downloads it apart from the app and runs it as a child process, like
//! `harness-embed` (ADR 0037). No network, writes no files in `serve` mode. Logs go to stderr.
//!
//! Modes (`main.rs`): `serve` (JSON lines on stdio, [`protocol`]), `transcribe`, `replay` and
//! `bundle` ([`commands`]).

pub mod commands;
pub mod models;
pub mod protocol;
