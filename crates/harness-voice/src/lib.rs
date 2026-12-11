//! Voice input without models. The model code lives in the `harness-voice` helper
//! (`crates/harness-voice-helper`); this crate has the logic around it, so it builds and tests
//! everywhere.
//!
//! Flow: audio goes into a [`Recorder`] (segmenter + speech model). It returns typed
//! [`Decision`]s. Each decision says what the pipeline did and why. [`timeline::build`] then
//! merges the words with the UI actions into the Markdown the Agent gets. A [`bundle`] keeps all
//! of it on disk, and [`replay`] runs a bundle again and compares the result.
//!
//! Times are audio milliseconds since the first sample of a recording (`sample / 16`).

pub mod audio;
pub mod bundle;
pub mod config;
pub mod decision;
pub mod driver;
pub mod lang;
pub mod models;
pub mod replay;
mod segmenter;
pub mod timeline;
pub mod traits;

pub use config::PipelineConfig;
pub use decision::Decision;
pub use driver::Recorder;
pub use timeline::VoiceAction;
pub use traits::{Asr, AsrError, EnergyVad, Transcript, Vad, Word};
