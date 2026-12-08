//! Harness-managed runtimes for Agents (ADR 0007): pinned Node and uv in app data, verified by
//! sha256, never the user's system installs. Downloads go through `http::download` (timeouts, size cap, sha256 checked while streaming); archives are
//! unpacked with the system `tar` (bsdtar reads zip too).

use std::path::{Path, PathBuf};

use crate::proc;

struct Pin {
    name: &'static str,
    url: String,
    sha256: &'static str,
    /// Directory the archive unpacks to.
    top: String,
    /// Directory (relative to the unpacked root) holding the executables.
    bin: &'static str,
}

const NODE_VERSION: &str = "24.22.1";
const UV_VERSION: &str = "0.13.5";

fn node_pin() -> anyhow::Result<Pin> {
    let (arch, sha256) = match std::env::consts::ARCH {
        "aarch64" => ("arm64", "89c682593d76cd44233fa53b1563264e7de9cbb189cad169135c5b4fadfbc0a7"),
        "x86_64" => ("x64", "d132557e7ee2b85af08b0c8c34338e65c6430f2238d01f727728ef42dc83b035"),
        a => anyhow::bail!("unsupported architecture {a}"),
    };
    let top = format!("node-v{NODE_VERSION}-darwin-{arch}");
    Ok(Pin { name: "node", url: format!("https://nodejs.org/dist/v{NODE_VERSION}/{top}.tar.gz"), sha256, top, bin: "bin" })
}

fn uv_pin() -> anyhow::Result<Pin> {
    let (target, sha256) = match std::env::consts::ARCH {
        "aarch64" => ("aarch64-apple-darwin", "743f85035a1996ecb350659e01cd9faea9709829be09b1b4b03c73eaf3c9cd73"),
        "x86_64" => ("x86_64-apple-darwin", "b0f52b0e3945b4107d89024ea38e625683011fbfc05a0d98f9fa2d6dcee28c66"),
        a => anyhow::bail!("unsupported architecture {a}"),
    };
    let top = format!("uv-{target}");
    Ok(Pin { name: "uv", url: format!("https://github.com/astral-sh/uv/releases/download/{UV_VERSION}/{top}.tar.gz"), sha256, top, bin: "" })
}

/// Registry platform key of this machine.
pub fn platform() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "darwin-aarch64",
        _ => "darwin-x86_64",
    }
}

pub struct Toolchain {
    root: PathBuf,
    lock: tokio::sync::Mutex<()>,
}

impl Toolchain {
    pub fn new(data_dir: &Path) -> Self {
        Self { root: data_dir.join("toolchain"), lock: Default::default() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn dir(&self, pin: &Pin) -> PathBuf {
        self.root.join(&pin.top)
    }

    /// Bin directory of the pinned runtime, installing it first if needed.
    async fn ensure(&self, pin: Pin) -> anyhow::Result<PathBuf> {
        let _guard = self.lock.lock().await;
        let dir = self.dir(&pin);
        let bin = dir.join(pin.bin);
        if bin.exists() && intact(&pin, &bin) {
            return Ok(bin);
        }
        // A copy that lost Node's `bin/npm` symlinks runs `require('../lib/cli.js')` from `bin/`.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&self.root)?;
        // Left by a quit or crash mid-install; none can be in use while we hold the lock.
        crate::fsutil::sweep_staging(&self.root);
        let result = async {
            // Removed when this future ends or is dropped.
            let staging = crate::fsutil::Staging::new(&self.root)?;
            let archive = staging.0.join("archive.tar.gz");
            crate::http::download(&pin.url, &archive, &crate::http::Opts::download().sha256(Some(pin.sha256)))
                .await
                .map_err(|e| crate::error::from_http(&e, format!("download {}: {e}", pin.url)))?;
            unpack(&archive, &staging.0).await?;
            std::fs::rename(staging.0.join(&pin.top), &dir)?;
            anyhow::Ok(())
        }
        .await;
        result.map_err(|e| crate::error::reword(&e, format!("installing {}: {e:#}", pin.name)))?;
        Ok(bin)
    }

    pub async fn node(&self) -> anyhow::Result<PathBuf> {
        self.ensure(node_pin()?).await
    }

    pub async fn uv(&self) -> anyhow::Result<PathBuf> {
        self.ensure(uv_pin()?).await
    }

    /// PATH for Agents and their tools: installed runtimes first, then the login-shell PATH.
    pub fn path(&self) -> String {
        let mut parts: Vec<String> =
            [node_pin(), uv_pin()].into_iter().flatten().map(|p| self.dir(&p).join(p.bin)).filter(|b| b.exists()).map(|b| b.display().to_string()).collect();
        parts.push(crate::env::login_path().to_owned());
        parts.join(":")
    }
}

/// Node's `bin/npm` and `bin/npx` must be symlinks into `lib/`; a copy that resolved them is broken.
fn intact(pin: &Pin, bin: &Path) -> bool {
    pin.name != "node" || ["npm", "npx"].iter().all(|f| bin.join(f).is_symlink())
}

pub async fn unpack(archive: &Path, into: &Path) -> anyhow::Result<()> {
    let opts = proc::Opts::new(proc::UNPACK).arg("-xf").arg(archive).arg("-C").arg(into);
    let out = proc::run("tar", opts).await.map_err(|e| anyhow::anyhow!("unpack {}: {e}", archive.display()))?;
    anyhow::ensure!(out.success(), "unpack {}: {}", archive.display(), out.stderr_lossy().trim());
    Ok(())
}

pub fn is_archive(url: &str) -> bool {
    let u = url.split(['?', '#']).next().unwrap_or(url).to_ascii_lowercase();
    [".zip", ".tar.gz", ".tgz", ".tar.bz2", ".tbz2", ".tar.xz", ".txz", ".tar"].iter().any(|e| u.ends_with(e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_without_npm_symlinks_is_not_intact() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("npm"), "require('../lib/cli.js')").unwrap();
        std::os::unix::fs::symlink("../lib/npx-cli.js", bin.join("npx")).unwrap();
        assert!(!intact(&node_pin().unwrap(), &bin));
        std::fs::remove_file(bin.join("npm")).unwrap();
        std::os::unix::fs::symlink("../lib/npm-cli.js", bin.join("npm")).unwrap();
        assert!(intact(&node_pin().unwrap(), &bin));
        assert!(intact(&uv_pin().unwrap(), &bin));
    }

    #[tokio::test]
    async fn staging_goes_with_a_dropped_install_and_leftovers_are_swept() {
        let data = tempfile::tempdir().unwrap();
        let tc = Toolchain::new(data.path());
        let left = tc.root().join(".staging-left-by-a-crash");
        std::fs::create_dir_all(left.join("made-up-runtime/bin")).unwrap();
        // Accepts and never answers, so the download waits until the install is dropped.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("https://127.0.0.1:{}/made-up-runtime.tar.gz", listener.local_addr().unwrap().port());
        let server = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((socket, _)) = listener.accept().await {
                held.push(socket);
            }
        });
        let staging = || -> Vec<PathBuf> {
            std::fs::read_dir(tc.root()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(".staging-")).map(|e| e.path()).collect()
        };
        let pin = Pin { name: "made-up", url, sha256: "00", top: "made-up-runtime".into(), bin: "bin" };
        {
            let install = tc.ensure(pin);
            tokio::pin!(install);
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
            loop {
                tokio::select! {
                    r = &mut install => panic!("the install ended: {r:?}"),
                    () = tokio::time::sleep(std::time::Duration::from_millis(10)) => {}
                }
                let now = staging();
                if now.len() == 1 && now[0] != left {
                    break;
                }
                assert!(std::time::Instant::now() < deadline, "staging dirs: {now:?}");
            }
        }
        assert_eq!(staging(), Vec::<PathBuf>::new(), "the leftover is swept and the dropped install's staging removed");
        server.abort();
    }
}
