//! Pinned model files, for the downloader (a later phase) and for the helper to name what it
//! loaded. URLs point at fixed commits; each file has a sha256 and a size.
//!
//! Layout after download: `<models dir>/<MODEL_ID>/` with the three ASR files, and
//! `<models dir>/<VAD_ID>/silero_vad.onnx`.

use serde::{Deserialize, Serialize};

use crate::bundle::{AsrModel, FileHash, ModelsInfo, RuntimeInfo, VadModel};

/// What the helper loaded: its `ready` line, and the models and runtime in `recording.json`.
/// Missing fields take defaults.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LoadedInfo {
    /// ASR model id ([`MODEL_ID`] for the pinned model).
    pub asr: String,
    /// VAD model id, or `energy` if the Silero model is missing.
    pub vad: String,
    pub provider: String,
    pub threads: u32,
    pub ort: String,
}

impl LoadedInfo {
    /// Model info for `recording.json`. The sha256 values are the pins (the core checks them on
    /// download); for other models they are left out.
    pub fn models(&self) -> ModelsInfo {
        let pinned = self.asr == MODEL_ID;
        ModelsInfo {
            asr: Some(AsrModel {
                id: self.asr.clone(),
                files: if pinned { ASR_FILES.iter().map(|f| FileHash { name: f.name.into(), sha256: f.sha256.into() }).collect() } else { vec![] },
            }),
            vad: Some(VadModel { id: self.vad.clone(), sha256: (self.vad == VAD_ID).then(|| VAD_FILE.sha256.to_string()) }),
        }
    }

    pub fn runtime(&self) -> RuntimeInfo {
        RuntimeInfo { ort: Some(self.ort.clone()), provider: Some(self.provider.clone()), threads: Some(self.threads) }
    }
}

/// One file to download.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FilePin {
    pub name: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub size: u64,
}

/// Parakeet TDT 0.6B v3, int8 ONNX export (CC-BY-4.0, NVIDIA; export by istupakov).
pub const MODEL_ID: &str = "parakeet-tdt-0.6b-v3-int8@8f23f0c";

pub const ASR_BASE: &str = "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce/";

pub const ASR_FILES: [FilePin; 3] = [
    FilePin {
        name: "encoder-model.int8.onnx",
        url: "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce/encoder-model.int8.onnx",
        sha256: "6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09",
        size: 652_183_999,
    },
    FilePin {
        name: "decoder_joint-model.int8.onnx",
        url: "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce/decoder_joint-model.int8.onnx",
        sha256: "eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70",
        size: 18_202_004,
    },
    FilePin {
        name: "vocab.txt",
        url: "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce/vocab.txt",
        sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
        size: 93_939,
    },
];

/// Silero VAD v5 (MIT).
pub const VAD_ID: &str = "silero-vad-v5@446da2a";

pub const VAD_FILE: FilePin = FilePin {
    name: "silero_vad.onnx",
    url: "https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad.onnx",
    sha256: "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
    size: 2_204_103,
};

/// Total download size of the models in bytes.
pub fn total_size() -> u64 {
    ASR_FILES.iter().map(|f| f.size).sum::<u64>() + VAD_FILE.size
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_are_consistent() {
        for f in ASR_FILES {
            assert_eq!(f.url, format!("{ASR_BASE}{}", f.name));
            assert_eq!(f.sha256.len(), 64);
        }
        assert!(VAD_FILE.url.ends_with(VAD_FILE.name));
        let commit = MODEL_ID.split('@').nth(1).expect("id has a commit");
        assert!(ASR_BASE.contains(&format!("/resolve/{commit}")));
        assert!(total_size() > 600_000_000);
    }
}
