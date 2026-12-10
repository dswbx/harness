//! The downloads voice input needs (ADR 0044), pinned by sha256 like semantic search's
//! (`search/install.rs`): the `harness-voice` helper into
//! `<data dir>/runtimes/voice/<version>-<arch>/`, the speech model into
//! `<data dir>/models/<MODEL_ID>/` and the Silero VAD into `<data dir>/models/<VAD_ID>/`. Each goes
//! into a staging dir first and is renamed into place only when every file matched its sha256, so
//! a failed or cancelled install leaves nothing behind.
//!
//! The helper's URL and sha256 come from the release build (`release.yml` sets
//! `HARNESS_VOICE_URL_AARCH64`, `HARNESS_VOICE_SHA256_AARCH64`, `HARNESS_VOICE_VERSION`). There is
//! no x86_64 helper: ONNX Runtime has no prebuilt library for Intel Macs, so voice is Apple
//! Silicon only. A dev build has no pin: env `HARNESS_VOICE_HELPER=<path>` points at a local
//! `harness-voice` instead.

use std::path::{Path, PathBuf};

use harness_voice::models::{ASR_FILES, MODEL_ID, VAD_FILE, VAD_ID};

use crate::fsutil::Staging;
use crate::search::install::{self as embed_install, HelperPin, Sum};

/// The helper's file name in its dir.
pub const HELPER_EXE: &str = "harness-voice";
/// Env var with the path of a local helper (development): no helper download then.
pub const HELPER_ENV: &str = "HARNESS_VOICE_HELPER";
pub const NO_HELPER: &str = "this build has no voice helper; set HARNESS_VOICE_HELPER for dev";
pub const UNSUPPORTED: &str = "voice input needs a Mac with Apple Silicon";

/// One pinned model file.
#[derive(Debug, Clone)]
pub struct ModelFile {
    pub name: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
}

/// One model: its folder name in `models/` and its files.
#[derive(Debug, Clone)]
pub struct ModelPin {
    pub id: String,
    pub files: Vec<ModelFile>,
}

/// Everything `install` downloads.
#[derive(Debug, Clone)]
pub struct Pins {
    pub asr: ModelPin,
    pub vad: ModelPin,
    pub helper: HelperPin,
    /// Allow `http://` URLs (tests).
    pub insecure: bool,
}

fn file(f: &harness_voice::models::FilePin) -> ModelFile {
    ModelFile { name: f.name.into(), url: f.url.into(), sha256: f.sha256.into(), size: f.size }
}

impl Pins {
    /// The pins of this build, with `HARNESS_VOICE_HELPER` from the env.
    pub fn current() -> Self {
        let local = std::env::var_os(HELPER_ENV).filter(|v| !v.is_empty()).map(PathBuf::from);
        Self {
            asr: ModelPin { id: MODEL_ID.into(), files: ASR_FILES.iter().map(file).collect() },
            vad: ModelPin { id: VAD_ID.into(), files: vec![file(&VAD_FILE)] },
            helper: local.map_or_else(built_helper, HelperPin::Local),
            insecure: false,
        }
    }

    /// Whether this Mac can run voice input: Apple Silicon, or a local helper (dev).
    pub fn supported(&self) -> bool {
        std::env::consts::ARCH == "aarch64" || matches!(self.helper, HelperPin::Local(_))
    }

    /// Bytes of all model files.
    pub fn model_bytes(&self) -> u64 {
        self.asr.files.iter().chain(&self.vad.files).map(|f| f.size).sum()
    }
}

/// The helper pin the release build baked in. Only aarch64 has one.
fn built_helper() -> HelperPin {
    let (url, sha256) = match std::env::consts::ARCH {
        "aarch64" => (option_env!("HARNESS_VOICE_URL_AARCH64"), option_env!("HARNESS_VOICE_SHA256_AARCH64")),
        _ => (None, None),
    };
    match (url, sha256) {
        (Some(url), Some(sha256)) if !url.is_empty() && !sha256.is_empty() => HelperPin::Download {
            url: url.into(),
            sha256: sha256.into(),
            version: option_env!("HARNESS_VOICE_VERSION").filter(|v| !v.is_empty()).unwrap_or(env!("CARGO_PKG_VERSION")).into(),
        },
        _ => HelperPin::Missing,
    }
}

/// `<data dir>/models/`: the helper gets this as `--models` and finds both models in it.
pub fn models_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("models")
}

/// `<data dir>/runtimes/voice/`: every downloaded helper version.
pub fn helper_root(data_dir: &Path) -> PathBuf {
    data_dir.join("runtimes").join("voice")
}

fn helper_dir(data_dir: &Path, version: &str) -> PathBuf {
    helper_root(data_dir).join(format!("{version}-{}", std::env::consts::ARCH))
}

/// What `install` put in place.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Installed {
    pub helper: PathBuf,
    /// `<data dir>/models/`.
    pub models_dir: PathBuf,
}

/// Whether the model's files are all there, each at its pinned size (the sha256 was checked when
/// they were downloaded; the dir only appears after that).
fn model_present(data_dir: &Path, m: &ModelPin) -> bool {
    let dir = models_dir(data_dir).join(&m.id);
    m.files.iter().all(|f| std::fs::metadata(dir.join(&f.name)).is_ok_and(|meta| meta.is_file() && meta.len() == f.size))
}

/// The helper file, if it is in place.
fn helper_path(data_dir: &Path, pins: &Pins) -> Option<PathBuf> {
    match &pins.helper {
        HelperPin::Missing => None,
        HelperPin::Local(path) => path.is_file().then(|| path.clone()),
        HelperPin::Download { version, .. } => Some(helper_dir(data_dir, version).join(HELPER_EXE)).filter(|p| p.is_file()),
    }
}

/// Whether `install` has nothing to download.
pub fn is_installed(data_dir: &Path, pins: &Pins) -> bool {
    helper_path(data_dir, pins).is_some() && model_present(data_dir, &pins.asr) && model_present(data_dir, &pins.vad)
}

/// What is installed now, without downloading.
pub fn installed(data_dir: &Path, pins: &Pins) -> Option<Installed> {
    is_installed(data_dir, pins).then(|| Installed { helper: helper_path(data_dir, pins).unwrap_or_default(), models_dir: models_dir(data_dir) })
}

fn sweep_staging(data_dir: &Path) {
    for parent in [models_dir(data_dir), helper_root(data_dir)] {
        crate::fsutil::sweep_staging(&parent);
    }
}

/// Downloads what is missing and returns the helper and models paths. `progress(done, total)`
/// gets the bytes of this call's downloads. The caller runs one install at a time.
pub async fn install(data_dir: &Path, pins: &Pins, progress: impl Fn(u64, u64) + Send + Sync + 'static) -> anyhow::Result<Installed> {
    anyhow::ensure!(pins.supported(), UNSUPPORTED);
    sweep_staging(data_dir);
    let missing: Vec<&ModelPin> = [&pins.asr, &pins.vad].into_iter().filter(|m| !model_present(data_dir, m)).collect();
    let sum = Sum::new(missing.iter().flat_map(|m| &m.files).map(|f| f.size).sum(), progress);
    let helper = match &pins.helper {
        HelperPin::Missing => anyhow::bail!(NO_HELPER),
        HelperPin::Local(path) => {
            anyhow::ensure!(path.is_file(), "{HELPER_ENV}={} is not a file", path.display());
            path.clone()
        }
        HelperPin::Download { url, sha256, version } => {
            let dir = helper_dir(data_dir, version);
            let exe = dir.join(HELPER_EXE);
            if !exe.is_file() {
                let root = helper_root(data_dir);
                let staging = Staging::new(&root)?;
                let file = staging.0.join(HELPER_EXE);
                embed_install::download(url, &file, sha256, None, pins.insecure, &sum)
                    .await
                    .map_err(|e| anyhow::anyhow!("downloading the voice helper: {e:#}"))?;
                embed_install::set_executable(&file)?;
                std::fs::rename(&staging.0, &dir)?;
                embed_install::prune_helpers(&root, &dir);
            }
            exe
        }
    };
    let models = models_dir(data_dir);
    for m in missing {
        let staging = Staging::new(&models)?;
        for f in &m.files {
            embed_install::download(&f.url, &staging.0.join(&f.name), &f.sha256, Some(f.size), pins.insecure, &sum)
                .await
                .map_err(|e| anyhow::anyhow!("downloading the voice model ({}): {e:#}", f.name))?;
        }
        let dir = models.join(&m.id);
        // A dir left from an older, incomplete layout would block the rename.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::rename(&staging.0, &dir)?;
    }
    // Only now: a failed or cancelled install keeps the models there are.
    for m in [&pins.asr, &pins.vad] {
        embed_install::prune_models(&models.join(&m.id));
    }
    Ok(Installed { helper, models_dir: models })
}

/// Deletes every downloaded voice model (all revisions of the families `pins` names) and every downloaded
/// voice helper. A local helper and other models (semantic search) are not touched.
pub fn remove(data_dir: &Path, pins: &Pins) -> anyhow::Result<()> {
    sweep_staging(data_dir);
    let families = [embed_install::family(&pins.asr.id), embed_install::family(&pins.vad.id)];
    let model_dirs = std::fs::read_dir(models_dir(data_dir))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()) && families.iter().any(|f| embed_install::of_family(&e.file_name().to_string_lossy(), f)))
        .map(|e| e.path());
    for dir in model_dirs.chain([helper_root(data_dir)]) {
        match std::fs::remove_dir_all(&dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(anyhow::anyhow!("removing {}: {e}", dir.display())),
            _ => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// Serves `/<name>` with the bytes of `files`, 404 else.
    async fn serve(files: Vec<(&'static str, Vec<u8>)>) -> String {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let files = Arc::new(files);
        tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = l.accept().await else { return };
                let files = files.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let n = s.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let path = req.split_whitespace().nth(1).unwrap_or("/").trim_start_matches('/').to_owned();
                    let (status, body) = match files.iter().find(|(n, _)| *n == path) {
                        Some((_, b)) => ("200 OK", b.clone()),
                        None => ("404 Not Found", b"nope".to_vec()),
                    };
                    let mut r = format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len()).into_bytes();
                    r.extend_from_slice(&body);
                    let _ = s.write_all(&r).await;
                });
            }
        });
        format!("http://127.0.0.1:{port}")
    }

    fn sha(b: &[u8]) -> String {
        format!("{:x}", Sha256::digest(b))
    }

    const HELPER: &[u8] = b"#!/bin/sh\necho made-up voice helper\n";
    const ENCODER: &[u8] = b"made-up encoder";
    const VOCAB: &[u8] = b"made-up vocab";
    const VAD: &[u8] = b"made-up vad";

    fn mf(base: &str, name: &str, bytes: &[u8]) -> ModelFile {
        ModelFile { name: name.into(), url: format!("{base}/{name}"), sha256: sha(bytes), size: bytes.len() as u64 }
    }

    async fn pins() -> Pins {
        let base =
            serve(vec![("helper", HELPER.to_vec()), ("encoder.onnx", ENCODER.to_vec()), ("vocab.txt", VOCAB.to_vec()), ("vad.onnx", VAD.to_vec())]).await;
        Pins {
            asr: ModelPin { id: "made-up-asr@1".into(), files: vec![mf(&base, "encoder.onnx", ENCODER), mf(&base, "vocab.txt", VOCAB)] },
            vad: ModelPin { id: "made-up-vad@1".into(), files: vec![mf(&base, "vad.onnx", VAD)] },
            helper: HelperPin::Download { url: format!("{base}/helper"), sha256: sha(HELPER), version: "9.9.9".into() },
            insecure: true,
        }
    }

    #[tokio::test]
    async fn installs_both_models_and_the_helper_then_removes_only_its_own() {
        let data = tempfile::tempdir().unwrap();
        let mut pins = pins().await;
        if std::env::consts::ARCH != "aarch64" {
            pins.helper = HelperPin::Local(data.path().join("local-helper"));
            std::fs::write(data.path().join("local-helper"), HELPER).unwrap();
        }
        // Semantic search's model shares `models/`.
        let embed = data.path().join("models/bge-made-up@1");
        std::fs::create_dir_all(&embed).unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = seen.clone();
        assert!(!is_installed(data.path(), &pins));
        let got = install(data.path(), &pins, move |d, t| s.lock().unwrap().push((d, t))).await.unwrap();
        assert!(is_installed(data.path(), &pins));
        assert_eq!(installed(data.path(), &pins), Some(got.clone()));
        assert_eq!(got.models_dir, data.path().join("models"));
        assert_eq!(std::fs::read(got.models_dir.join("made-up-asr@1/vocab.txt")).unwrap(), VOCAB);
        assert_eq!(std::fs::read(got.models_dir.join("made-up-vad@1/vad.onnx")).unwrap(), VAD);
        assert_eq!(std::fs::read(&got.helper).unwrap(), HELPER);
        let last = *seen.lock().unwrap().last().unwrap();
        assert_eq!(last.0, last.1);
        // Installed: nothing more to download.
        seen.lock().unwrap().clear();
        let s = seen.clone();
        install(data.path(), &pins, move |d, t| s.lock().unwrap().push((d, t))).await.unwrap();
        assert!(seen.lock().unwrap().is_empty());

        // A new speech model revision prunes the old one, never the embed model.
        let old = got.models_dir.join("made-up-asr@1");
        pins.asr.id = "made-up-asr@2".into();
        install(data.path(), &pins, |_, _| {}).await.unwrap();
        assert!(!old.exists() && got.models_dir.join("made-up-asr@2").exists() && embed.exists());

        remove(data.path(), &pins).unwrap_or_else(|e| panic!("{e:#}"));
        assert!(!is_installed(data.path(), &pins));
        assert!(embed.exists(), "remove keeps other families");
        let left: Vec<_> = std::fs::read_dir(data.path().join("models")).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(left, vec![std::ffi::OsString::from("bge-made-up@1")]);
    }

    #[tokio::test]
    async fn a_bad_sha_leaves_nothing_of_that_model() {
        let data = tempfile::tempdir().unwrap();
        let mut pins = pins().await;
        pins.helper = HelperPin::Local(data.path().join("local-helper"));
        std::fs::write(data.path().join("local-helper"), HELPER).unwrap();
        pins.vad.files[0].sha256 = sha(b"something else");
        let err = install(data.path(), &pins, |_, _| {}).await.unwrap_err();
        assert!(format!("{err:#}").contains("vad.onnx"), "{err:#}");
        assert!(!data.path().join("models/made-up-vad@1").exists());
        assert!(std::fs::read_dir(data.path().join("models")).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().starts_with(".staging")));
    }

    #[test]
    fn the_real_pins_and_no_helper() {
        let p = Pins { helper: HelperPin::Missing, ..Pins::current() };
        assert_eq!(p.asr.id, MODEL_ID);
        assert_eq!(p.model_bytes(), harness_voice::models::total_size());
        assert_eq!(p.supported(), std::env::consts::ARCH == "aarch64");
        assert!(Pins { helper: HelperPin::Local("/x".into()), ..p }.supported());
    }
}
