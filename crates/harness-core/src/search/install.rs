//! The two downloads semantic search needs (ADR 0037 v2), pinned by sha256 like the toolchain
//! (ADR 0007): the `harness-embed` helper into `<data dir>/runtimes/embed/<version>-<arch>/` and
//! the model into `<data dir>/models/<model id>/`. Each goes into a staging dir first and is
//! renamed into place only when every file matched its sha256, so a failed or cancelled install
//! leaves nothing behind.
//!
//! The helper's URL and sha256 come from the release build (`release.yml` sets
//! `HARNESS_EMBED_URL_<ARCH>`, `HARNESS_EMBED_SHA256_<ARCH>`, `HARNESS_EMBED_VERSION`). A dev
//! build has none: env `HARNESS_EMBED_HELPER=<path>` points at a local `harness-embed` instead.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use crate::fsutil::Staging;

/// Stored vectors carry this id: a new model or revision re-embeds everything.
pub const MODEL_ID: &str = "bge-small-en-v1.5@5c38ec7";
const MODEL_BASE: &str = "https://huggingface.co/BAAI/bge-small-en-v1.5/resolve/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a";
/// Vector hits of this model scoring this or less are dropped: with bge-small-en-v1.5 every pair
/// of texts scores above 0. Measured with the real helper on made-up docs (9 short queries, 12
/// docs): related pairs 0.63 to 0.79 (median 0.70), unrelated median 0.47, p95 0.58, max 0.65 (a
/// two-word filler message). 0.6 keeps every related pair and drops about 97% of the rest.
pub const MIN_SIMILARITY: f32 = 0.6;
/// The helper's file name in its dir.
pub const HELPER_EXE: &str = "harness-embed";
/// Env var with the path of a local helper (development): no helper download then.
pub const HELPER_ENV: &str = "HARNESS_EMBED_HELPER";
pub const NO_HELPER: &str = "this build has no embed helper; set HARNESS_EMBED_HELPER for dev";

/// One pinned file.
#[derive(Debug, Clone)]
pub struct FilePin {
    pub name: String,
    pub sha256: String,
    pub size: u64,
}

/// The embed helper: `<data dir>/runtimes/embed/<version>-<arch>/harness-embed`.
pub const HELPER: HelperKind = HelperKind { dir: "embed", exe: HELPER_EXE, env: HELPER_ENV, missing: NO_HELPER, name: "embed helper" };

/// Where the helper comes from.
#[derive(Debug, Clone)]
pub enum HelperPin {
    /// Downloaded once per app version and arch.
    Download { url: String, sha256: String, version: String },
    /// A local binary (the helper's dev env var, `HelperKind::env`), used as is.
    Local(PathBuf),
    /// Neither: semantic search cannot start.
    Missing,
}

/// Everything `install` downloads.
#[derive(Debug, Clone)]
pub struct Pins {
    pub model_id: String,
    /// URL prefix of the model files (`<base>/<file name>`).
    pub model_base: String,
    pub model_files: Vec<FilePin>,
    pub helper: HelperPin,
    /// Allow `http://` URLs (tests).
    pub insecure: bool,
}

fn pin(name: &str, sha256: &str, size: u64) -> FilePin {
    FilePin { name: name.into(), sha256: sha256.into(), size }
}

impl Pins {
    /// The pins of this build, with `HARNESS_EMBED_HELPER` from the env.
    pub fn current() -> Self {
        Self {
            model_id: MODEL_ID.into(),
            model_base: MODEL_BASE.into(),
            model_files: vec![
                pin("model.safetensors", "3c9f31665447c8911517620762200d2245a2518d6e7208acc78cd9db317e21ad", 133_466_304),
                pin("tokenizer.json", "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66", 711_396),
                pin("config.json", "094f8e891b932f2000c92cfc663bac4c62069f5d8af5b5278c4306aef3084750", 743),
            ],
            helper: HELPER.pin(built_helper),
            insecure: false,
        }
    }
}

impl Pins {
    /// Whether this build downloads its own helper (a release build).
    pub fn helper_is_pinned(&self) -> bool {
        matches!(self.helper, HelperPin::Download { .. })
    }
}

/// The helper pin the release build baked in for this arch.
fn built_helper() -> HelperPin {
    let (url, sha256) = match std::env::consts::ARCH {
        "aarch64" => (option_env!("HARNESS_EMBED_URL_AARCH64"), option_env!("HARNESS_EMBED_SHA256_AARCH64")),
        "x86_64" => (option_env!("HARNESS_EMBED_URL_X86_64"), option_env!("HARNESS_EMBED_SHA256_X86_64")),
        _ => (None, None),
    };
    release_pin(url, sha256, option_env!("HARNESS_EMBED_VERSION"))
}

/// A release build's helper pin from the values baked in at build time: `Missing` without a URL or
/// sha256. Without a version, the app's version.
pub(crate) fn release_pin(url: Option<&str>, sha256: Option<&str>, version: Option<&str>) -> HelperPin {
    match (url, sha256) {
        (Some(url), Some(sha256)) if !url.is_empty() && !sha256.is_empty() => HelperPin::Download {
            url: url.into(),
            sha256: sha256.into(),
            version: version.filter(|v| !v.is_empty()).unwrap_or(env!("CARGO_PKG_VERSION")).into(),
        },
        _ => HelperPin::Missing,
    }
}

/// One helper program (the embed helper, the voice helper): where its downloads go, its file
/// name and its dev env var.
#[derive(Debug, Clone, Copy)]
pub struct HelperKind {
    /// `<data dir>/runtimes/<dir>/` holds every downloaded version.
    pub dir: &'static str,
    /// The file name in a version's folder.
    pub exe: &'static str,
    /// Env var with the path of a local helper (development): no download then.
    pub env: &'static str,
    /// The error when the build has no pin and no local helper.
    pub missing: &'static str,
    /// For error messages: "embed helper".
    pub name: &'static str,
}

impl HelperKind {
    /// `<data dir>/runtimes/<dir>/`: every downloaded version.
    pub fn root(&self, data_dir: &Path) -> PathBuf {
        data_dir.join("runtimes").join(self.dir)
    }

    fn version_dir(&self, data_dir: &Path, version: &str) -> PathBuf {
        self.root(data_dir).join(format!("{version}-{}", std::env::consts::ARCH))
    }

    /// The local helper from the env, else `built` (the release build's pin).
    pub(crate) fn pin(&self, built: fn() -> HelperPin) -> HelperPin {
        std::env::var_os(self.env).filter(|v| !v.is_empty()).map(PathBuf::from).map_or_else(built, HelperPin::Local)
    }

    /// The helper file, if it is in place.
    pub(crate) fn path(&self, data_dir: &Path, pin: &HelperPin) -> Option<PathBuf> {
        match pin {
            HelperPin::Missing => None,
            HelperPin::Local(path) => path.is_file().then(|| path.clone()),
            HelperPin::Download { version, .. } => Some(self.version_dir(data_dir, version).join(self.exe)).filter(|p| p.is_file()),
        }
    }

    /// Puts the helper in place and returns its path: a local one as is; a pinned one is
    /// downloaded once per version into a staging dir, renamed into place when its sha256
    /// matched, and older versions are removed.
    pub(crate) async fn install(&self, data_dir: &Path, pin: &HelperPin, insecure: bool, sum: &Arc<Sum>) -> anyhow::Result<PathBuf> {
        match pin {
            HelperPin::Missing => anyhow::bail!(self.missing),
            HelperPin::Local(path) => {
                anyhow::ensure!(path.is_file(), "{}={} is not a file", self.env, path.display());
                Ok(path.clone())
            }
            HelperPin::Download { url, sha256, version } => {
                let dir = self.version_dir(data_dir, version);
                let exe = dir.join(self.exe);
                if !exe.is_file() {
                    let root = self.root(data_dir);
                    let staging = Staging::new(&root)?;
                    let file = staging.0.join(self.exe);
                    download(url, &file, sha256, None, insecure, sum).await.map_err(|e| anyhow::anyhow!("downloading the {}: {e:#}", self.name))?;
                    set_executable(&file)?;
                    std::fs::rename(&staging.0, &dir)?;
                    prune_helpers(&root, &dir);
                }
                Ok(exe)
            }
        }
    }
}

/// `<data dir>/models/<model id>/`.
pub fn model_dir(data_dir: &Path, model_id: &str) -> PathBuf {
    data_dir.join("models").join(model_id)
}

/// What `install` put in place.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Installed {
    pub helper: PathBuf,
    pub model_dir: PathBuf,
}

/// Whether the model files are all there, each at its pinned size (the sha256 was checked when
/// they were downloaded; the dir only appears after that).
fn model_present(dir: &Path, pins: &Pins) -> bool {
    pins.model_files.iter().all(|f| std::fs::metadata(dir.join(&f.name)).is_ok_and(|m| m.is_file() && m.len() == f.size))
}

/// Whether `install` has nothing to download: the model is there and the helper too (a local
/// helper counts when its file exists).
pub fn is_installed(data_dir: &Path, pins: &Pins) -> bool {
    HELPER.path(data_dir, &pins.helper).is_some() && model_present(&model_dir(data_dir, &pins.model_id), pins)
}

/// Removes staging dirs a crash or kill left behind (a drop removes them otherwise): in
/// `models/` and in the helper root.
fn sweep_staging(data_dir: &Path) {
    for parent in [data_dir.join("models"), HELPER.root(data_dir)] {
        crate::fsutil::sweep_staging(&parent);
    }
}

/// Downloads what is missing and returns the helper and model paths. `progress(done, total)`
/// gets the bytes of this call's downloads (none when everything is installed). Not safe to run
/// twice at once for one data dir: the caller runs one install at a time.
pub async fn install(data_dir: &Path, pins: &Pins, progress: impl Fn(u64, u64) + Send + Sync + 'static) -> anyhow::Result<Installed> {
    sweep_staging(data_dir);
    let model_dir = model_dir(data_dir, &pins.model_id);
    let model_missing = !model_present(&model_dir, pins);
    let progress = Sum::new(if model_missing { pins.model_files.iter().map(|f| f.size).sum() } else { 0 }, progress);
    let helper = HELPER.install(data_dir, &pins.helper, pins.insecure, &progress).await?;
    if model_missing {
        let models = model_dir.parent().unwrap_or(data_dir);
        let staging = Staging::new(models)?;
        for f in &pins.model_files {
            let url = format!("{}/{}", pins.model_base, f.name);
            download(&url, &staging.0.join(&f.name), &f.sha256, Some(f.size), pins.insecure, &progress)
                .await
                .map_err(|e| anyhow::anyhow!("downloading the model ({}): {e:#}", f.name))?;
        }
        // A dir left from an older, incomplete layout would block the rename.
        let _ = std::fs::remove_dir_all(&model_dir);
        std::fs::rename(&staging.0, &model_dir)?;
    }
    // Only now: a failed or cancelled install keeps the models there are.
    prune_models(&model_dir);
    Ok(Installed { helper, model_dir })
}

/// The model family of a model id: the part before `@` (`bge-small-en-v1.5`). `models/` is
/// shared with voice input (ADR 0044): prune and remove touch only folders of their own family.
pub(crate) fn family(model_id: &str) -> &str {
    model_id.split_once('@').map_or(model_id, |(f, _)| f)
}

/// Whether `name` (a folder in `models/`) holds a model of family `family`.
pub(crate) fn of_family(name: &str, family: &str) -> bool {
    self::family(name) == family
}

/// Deletes every downloaded model of `model_id`'s family (all revisions) and every downloaded
/// helper. A local helper (`HARNESS_EMBED_HELPER`) and other families' models are not touched.
pub fn remove(data_dir: &Path, model_id: &str) -> anyhow::Result<()> {
    sweep_staging(data_dir);
    let models = data_dir.join("models");
    let family = family(model_id);
    let model_dirs = std::fs::read_dir(&models)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()) && of_family(&e.file_name().to_string_lossy(), family))
        .map(|e| e.path());
    for dir in model_dirs.chain([HELPER.root(data_dir)]) {
        match std::fs::remove_dir_all(&dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(anyhow::anyhow!("removing {}: {e}", dir.display())),
            _ => {}
        }
    }
    Ok(())
}

/// Bytes of all downloads of one install: `done` counts finished files, plus the one in flight.
pub(crate) struct Sum {
    done: AtomicU64,
    total: AtomicU64,
    cb: Box<dyn Fn(u64, u64) + Send + Sync>,
}

impl Sum {
    /// `total`: bytes known up front (0 if none yet).
    pub(crate) fn new(total: u64, cb: impl Fn(u64, u64) + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self { done: AtomicU64::new(0), total: AtomicU64::new(total), cb: Box::new(cb) })
    }
}

pub(crate) async fn download(url: &str, dest: &Path, sha256: &str, size: Option<u64>, insecure: bool, sum: &Arc<Sum>) -> anyhow::Result<()> {
    let base = sum.done.load(Ordering::SeqCst);
    // A file of unknown size (the helper) adds its size once the server says it.
    let counted = Arc::new(AtomicBool::new(size.is_some()));
    let s = sum.clone();
    let on = crate::http::Progress::new(move |n, total| {
        if let Some(t) = total
            && !counted.swap(true, Ordering::SeqCst)
        {
            s.total.fetch_add(t, Ordering::SeqCst);
        }
        let total = s.total.load(Ordering::SeqCst);
        (s.cb)(base + n, total.max(base + n));
    });
    let opts = crate::http::Opts::download().sha256(Some(sha256)).insecure(insecure).on_progress(on);
    crate::http::download(url, dest, &opts).await.map_err(|e| crate::error::from_http(&e, format!("{url}: {e}")))?;
    let len = std::fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    sum.done.store(base + len, Ordering::SeqCst);
    Ok(())
}

pub(crate) fn set_executable(file: &Path) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755))?;
    Ok(())
}

/// Removes helper versions other than `keep` (an app update leaves the old one behind).
fn prune_helpers(root: &Path, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for e in entries.flatten() {
        let path = e.path();
        if path != keep && !e.file_name().to_string_lossy().starts_with('.') {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

/// Removes model folders of the same family other than `keep` (a new model pin leaves the old one
/// behind), beside it in `models/`. Other families (voice input's models), staging dirs and files
/// are left alone.
pub(crate) fn prune_models(keep: &Path) {
    let Some(Ok(entries)) = keep.parent().map(std::fs::read_dir) else { return };
    let family = family(keep.file_name().and_then(|n| n.to_str()).unwrap_or(""));
    for e in entries.flatten() {
        let path = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if path != keep && !name.starts_with('.') && of_family(&name, family) && e.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::sync::Mutex;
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

    const HELPER: &[u8] = b"#!/bin/sh\necho made-up helper\n";
    const WEIGHTS: &[u8] = b"made-up weights";
    const TOKENIZER: &[u8] = b"{\"made\":\"up\"}";

    async fn pins() -> Pins {
        let base = serve(vec![("helper", HELPER.to_vec()), ("m/weights.bin", WEIGHTS.to_vec()), ("m/tokenizer.json", TOKENIZER.to_vec())]).await;
        Pins {
            model_id: "made-up-model@1".into(),
            model_base: format!("{base}/m"),
            model_files: vec![pin("weights.bin", &sha(WEIGHTS), WEIGHTS.len() as u64), pin("tokenizer.json", &sha(TOKENIZER), TOKENIZER.len() as u64)],
            helper: HelperPin::Download { url: format!("{base}/helper"), sha256: sha(HELPER), version: "9.9.9".into() },
            insecure: true,
        }
    }

    /// Every path under `dir`, relative, sorted.
    fn tree(dir: &Path) -> Vec<String> {
        fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) {
            for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                let p = e.path();
                out.push(p.strip_prefix(root).unwrap().display().to_string());
                if p.is_dir() {
                    walk(root, &p, out);
                }
            }
        }
        let mut out = Vec::new();
        walk(dir, dir, &mut out);
        out.sort();
        out
    }

    #[tokio::test]
    async fn good_sha_installs_both_with_progress_and_an_executable_helper() {
        let data = tempfile::tempdir().unwrap();
        let pins = pins().await;
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = seen.clone();
        let got = install(data.path(), &pins, move |d, t| s.lock().unwrap().push((d, t))).await.unwrap();
        let arch = std::env::consts::ARCH;
        assert_eq!(got.helper, data.path().join(format!("runtimes/embed/9.9.9-{arch}/harness-embed")));
        assert_eq!(got.model_dir, data.path().join("models/made-up-model@1"));
        assert_eq!(std::fs::read(&got.helper).unwrap(), HELPER);
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&got.helper).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(std::fs::read(got.model_dir.join("weights.bin")).unwrap(), WEIGHTS);
        let all = (HELPER.len() + WEIGHTS.len() + TOKENIZER.len()) as u64;
        assert_eq!(seen.lock().unwrap().last(), Some(&(all, all)));
        assert!(seen.lock().unwrap().iter().all(|(d, t)| d <= t));
        // No staging dirs left.
        assert!(tree(data.path()).iter().all(|p| !p.contains(".staging") && !p.contains(".part")), "{:?}", tree(data.path()));

        // Installed: a second call downloads nothing.
        seen.lock().unwrap().clear();
        let s = seen.clone();
        assert_eq!(install(data.path(), &pins, move |d, t| s.lock().unwrap().push((d, t))).await.unwrap(), got);
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_bad_sha_leaves_nothing() {
        let data = tempfile::tempdir().unwrap();
        let mut pins = pins().await;
        pins.model_files[1].sha256 = sha(b"something else");
        let err = install(data.path(), &pins, |_, _| {}).await.unwrap_err();
        assert!(format!("{err:#}").contains("tokenizer.json"), "{err:#}");
        // The helper was fine and stays; of the model nothing is left, not even a staging dir.
        assert!(!data.path().join("models/made-up-model@1").exists());
        assert!(tree(&data.path().join("models")).is_empty(), "{:?}", tree(data.path()));

        // A bad helper sha: no helper dir.
        if let HelperPin::Download { sha256, .. } = &mut pins.helper {
            *sha256 = sha(b"not the helper");
        }
        let data = tempfile::tempdir().unwrap();
        assert!(install(data.path(), &pins, |_, _| {}).await.is_err());
        assert!(tree(data.path()).iter().all(|p| p == "runtimes" || p == "runtimes/embed"), "{:?}", tree(data.path()));
    }

    #[tokio::test]
    async fn no_helper_pin_fails_with_a_clear_message_and_a_local_helper_skips_the_download() {
        let data = tempfile::tempdir().unwrap();
        let mut pins = pins().await;
        pins.helper = HelperPin::Missing;
        assert_eq!(install(data.path(), &pins, |_, _| {}).await.unwrap_err().to_string(), NO_HELPER);

        let local = data.path().join("my-helper");
        pins.helper = HelperPin::Local(local.clone());
        assert!(install(data.path(), &pins, |_, _| {}).await.unwrap_err().to_string().contains("is not a file"));
        std::fs::write(&local, HELPER).unwrap();
        let got = install(data.path(), &pins, |_, _| {}).await.unwrap();
        assert_eq!(got.helper, local);
        assert!(!super::HELPER.root(data.path()).exists());
    }

    #[tokio::test]
    async fn staging_dirs_left_by_a_crash_are_swept_by_install_and_remove() {
        let data = tempfile::tempdir().unwrap();
        let pins = pins().await;
        let left = |d: &Path| [d.join("models/.staging-left"), super::HELPER.root(d).join(".staging-left")];
        for dir in left(data.path()) {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("model.safetensors"), "partial").unwrap();
        }
        assert!(!is_installed(data.path(), &pins));
        install(data.path(), &pins, |_, _| {}).await.unwrap();
        assert!(is_installed(data.path(), &pins));
        assert!(tree(data.path()).iter().all(|p| !p.contains(".staging")), "{:?}", tree(data.path()));
        for dir in left(data.path()) {
            std::fs::create_dir_all(&dir).unwrap();
        }
        remove(data.path(), &pins.model_id).unwrap();
        assert!(tree(data.path()).iter().all(|p| !p.contains(".staging")), "{:?}", tree(data.path()));
        assert!(!is_installed(data.path(), &pins));
    }

    #[tokio::test]
    async fn remove_deletes_both_and_a_new_version_prunes_the_old() {
        let data = tempfile::tempdir().unwrap();
        let mut pins = pins().await;
        install(data.path(), &pins, |_, _| {}).await.unwrap();
        if let HelperPin::Download { version, .. } = &mut pins.helper {
            *version = "10.0.0".into();
        }
        let got = install(data.path(), &pins, |_, _| {}).await.unwrap();
        let versions: Vec<_> = std::fs::read_dir(super::HELPER.root(data.path())).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(versions, vec![got.helper.parent().unwrap().file_name().unwrap().to_owned()]);

        std::fs::write(data.path().join("keep.json"), "{}").unwrap();
        remove(data.path(), &pins.model_id).unwrap();
        assert!(!got.helper.exists() && !got.model_dir.exists());
        assert!(data.path().join("keep.json").exists());
        // Nothing to remove is fine.
        remove(data.path(), &pins.model_id).unwrap();
    }

    #[tokio::test]
    async fn a_new_model_prunes_the_old_only_once_installed_and_remove_deletes_every_model() {
        let data = tempfile::tempdir().unwrap();
        let old = install(data.path(), &pins().await, |_, _| {}).await.unwrap().model_dir;
        let models = data.path().join("models");
        std::fs::write(models.join("notes.txt"), "made-up").unwrap();
        // Another family's model (voice input) shares `models/` and is never touched.
        std::fs::create_dir_all(models.join("other-model@1")).unwrap();
        // A new model whose download fails: the old one stays.
        let mut pins = pins().await;
        pins.model_id = "made-up-model@2".into();
        pins.model_files[1].sha256 = sha(b"something else");
        assert!(install(data.path(), &pins, |_, _| {}).await.is_err());
        assert!(old.join("weights.bin").exists());
        // Installed: the old model folder goes, a file beside it stays.
        let pins = Pins { model_id: "made-up-model@2".into(), ..self::pins().await };
        let new = install(data.path(), &pins, |_, _| {}).await.unwrap().model_dir;
        assert_eq!(tree(&models), ["made-up-model@2", "made-up-model@2/tokenizer.json", "made-up-model@2/weights.bin", "notes.txt", "other-model@1"]);
        // Remove: every model folder of the family, also one the current pins do not name.
        std::fs::create_dir_all(models.join("made-up-model@0")).unwrap();
        remove(data.path(), &pins.model_id).unwrap();
        assert!(!new.exists());
        assert_eq!(tree(&models), ["notes.txt", "other-model@1"]);
    }

    #[test]
    fn the_real_pins_name_the_model_revision() {
        let p = Pins::current();
        assert_eq!(p.model_id, MODEL_ID);
        assert_eq!(p.model_files.iter().map(|f| f.size).sum::<u64>(), 133_466_304 + 711_396 + 743);
        assert!(p.model_base.starts_with("https://huggingface.co/BAAI/bge-small-en-v1.5/resolve/5c38ec7"));
    }
}
