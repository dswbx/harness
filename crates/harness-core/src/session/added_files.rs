//! Files a Frontend adds to the Session (`FrontendAddFiles`), e.g. dropped on or pasted into the
//! canvas (plan `docs/plans/canvas-frontend.md`, section 9): copied into a folder of `frontend/`
//! the Frontend names (the canvas: `canvas/files`), never referenced in place. Removing what shows
//! a file does not delete it (the undo stack may bring it back). `FrontendOpenFile` opens them.

use std::io::Read;
use std::path::{Component, Path, PathBuf};

use base64::Engine;

use super::Session;
use crate::api::{AddedFile, AttachmentInput};

/// Largest image.
const MAX_IMAGE: u64 = 20 * 1024 * 1024;
/// Largest other file.
const MAX_FILE: u64 = 100 * 1024 * 1024;
/// Name suffixes tried on a clash (`a-2.png` ... ) before giving up.
const MAX_SUFFIX: u32 = 10_000;
/// Folders of `frontend/` the core writes itself: Frontend Tool outputs, and the images they named
/// (`frontend_files`). A Frontend adds no files there, and none there open.
const CORE_DIRS: [&str; 2] = ["tools", "files"];

/// Whether `rel` (relative to `frontend/`) is in a folder a Frontend may add files to: below a
/// folder (never a top-level file, the Frontend's documents such as `canvas.json`), only plain
/// names, and not in a folder the core writes.
fn in_added_area(rel: &str) -> bool {
    let parts: Vec<Component> = Path::new(rel).components().collect();
    parts.iter().all(|c| matches!(c, Component::Normal(_)))
        && parts.first().is_some_and(|c| !CORE_DIRS.iter().any(|d| c.as_os_str() == *d))
        && !parts.is_empty()
}

impl Session {
    /// Copies `files` into `frontend/<dir>/` (see `add`). `dir` is a folder of plain names, not a
    /// folder the core writes (`tools`, `files`).
    pub fn frontend_add_files(&self, dir: &str, files: Vec<AttachmentInput>) -> anyhow::Result<Vec<AddedFile>> {
        let (root, dir) = self.added_dir(dir)?;
        let added = {
            let _guard = self.frontend_write_lock.lock();
            add(&root, dir, files)?
        };
        self.mark_used();
        Ok(added)
    }

    /// Copies files the Frontend's Agent named by path into `frontend/<dir>/`, like `frontend_add_files`
    /// with path inputs. A relative `source` is relative to the Workspace's primary folder. Each one's
    /// real path (links and `..` resolved) must be inside that folder or the Session Directory.
    pub fn frontend_add_sources(&self, dir: &str, sources: &[String]) -> anyhow::Result<Vec<AddedFile>> {
        let (root, dir) = self.added_dir(dir)?;
        let folder = PathBuf::from(self.meta().folder);
        let files = sources.iter().map(|s| AttachmentInput::Path { path: source_path(&folder, s).display().to_string() }).collect();
        let allowed = Allowed::new(vec![("the Workspace", folder), ("the Session Directory", self.dir.clone())]);
        let added = {
            let _guard = self.frontend_write_lock.lock();
            add_in(&root, dir, files, Some(&allowed))?
        };
        self.mark_used();
        Ok(added)
    }

    /// Copies files `from` (another Session) added to its `frontend/` into this Session's
    /// `frontend/<dir>/`, like `frontend_add_files` with path inputs: a board element pasted from
    /// another board (ADR 0040). Each of `paths` is relative to `from`'s `frontend/` and must be a file
    /// a Frontend added there (a folder a Frontend adds to, see `in_added_area`); its real path must
    /// stay inside that `frontend/`. Never overwrites: a clashing name gets a suffix.
    pub fn frontend_add_from(&self, dir: &str, from: &Session, paths: &[String]) -> anyhow::Result<Vec<AddedFile>> {
        let (root, dir) = self.added_dir(dir)?;
        let files = paths
            .iter()
            .map(|p| {
                let rel = p.trim_matches('/');
                if Path::new(rel).components().count() < 2 || !in_added_area(rel) {
                    return Err(crate::error::not_found(format!("{rel} is not a file the Frontend added")));
                }
                let path = from.frontend_path(rel)?;
                if std::fs::symlink_metadata(&path).is_err() {
                    return Err(crate::error::not_found(format!("{rel} is not a file the Frontend added")));
                }
                Ok(AttachmentInput::Path { path: path.display().to_string() })
            })
            .collect::<anyhow::Result<Vec<_>>>()?;
        let allowed = Allowed::new(vec![("the other Session's Frontend directory", from.frontend_root()?)]);
        let added = {
            let _guard = self.frontend_write_lock.lock();
            add_in(&root, dir, files, Some(&allowed))?
        };
        self.mark_used();
        Ok(added)
    }

    /// Stores an image the core fetched (a Link Preview's) in `frontend/<dir>/`, named by its
    /// content (see `store_image`): the same image again is the same file, not a new copy.
    pub fn frontend_store_image(&self, dir: &str, name: String, mime: &str, bytes: &[u8]) -> anyhow::Result<AddedFile> {
        let (root, dir) = self.added_dir(dir)?;
        let _guard = self.frontend_write_lock.lock();
        store_image(&root, dir, name, mime, bytes)
    }

    /// The `frontend/` root and `dir` without outer slashes, when `dir` is a folder a Frontend adds
    /// files to (see `in_added_area`).
    fn added_dir<'a>(&self, dir: &'a str) -> anyhow::Result<(PathBuf, &'a str)> {
        let dir = dir.trim_matches('/');
        if !in_added_area(dir) {
            return Err(crate::error::invalid(format!("{dir:?} is not a folder a Frontend can add files to")));
        }
        // Checks links on the way: the folder must stay inside `frontend/`.
        self.frontend_path(dir)?;
        Ok((self.frontend_root()?, dir))
    }

    /// Opens a file a Frontend added (`rel` relative to `frontend/`) in its default app: a regular
    /// file (not a link) in a folder a Frontend adds to, never a top-level file of `frontend/` (its
    /// documents) and never one the core wrote (`tools/`, `files/`).
    pub async fn frontend_open_file(&self, rel: &str) -> anyhow::Result<()> {
        let path = self.frontend_path(rel)?;
        let parts = Path::new(rel).components().count();
        let regular = std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file());
        if parts < 2 || !in_added_area(rel) || !regular {
            return Err(crate::error::not_found(format!("{rel} is not a file the Frontend added")));
        }
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        let out = crate::proc::run(opener, crate::proc::Opts::new(crate::proc::LOCAL).arg(&path)).await?;
        anyhow::ensure!(out.success(), "could not open {rel}");
        Ok(())
    }
}

/// The folders a path source may lie in, each with its name for messages.
struct Allowed {
    dirs: Vec<(&'static str, PathBuf)>,
}

impl Allowed {
    fn new(dirs: Vec<(&'static str, PathBuf)>) -> Self {
        Self { dirs }
    }

    fn describe(&self) -> String {
        self.dirs.iter().map(|(name, d)| format!("{name} ({})", d.display())).collect::<Vec<_>>().join(" or ")
    }

    /// Whether `real` (a resolved path) is inside one of the folders.
    fn contains(&self, real: &Path) -> bool {
        self.dirs.iter().any(|(_, d)| std::fs::canonicalize(d).is_ok_and(|d| real.starts_with(d)))
    }
}

/// `source` as a path: absolute, or relative to `workspace`. Not resolved: `check` resolves the
/// opened file, so a link swapped in meanwhile cannot lead outside.
fn source_path(workspace: &Path, source: &str) -> PathBuf {
    let given = Path::new(source);
    if given.is_absolute() { given.to_path_buf() } else { workspace.join(given) }
}

/// The real path of an open file, from its descriptor (not from a name that can be swapped).
#[cfg(unix)]
fn fd_path(file: &std::fs::File) -> std::io::Result<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        // `fcntl(F_GETPATH)`, through rustix (the crate forbids `unsafe`).
        use std::os::unix::ffi::OsStrExt;
        let c = rustix::fs::getpath(file)?;
        Ok(PathBuf::from(std::ffi::OsStr::from_bytes(c.to_bytes())))
    }
    #[cfg(not(target_os = "macos"))]
    {
        use std::os::fd::AsRawFd;
        std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
    }
}

#[cfg(not(unix))]
fn fd_path(_file: &std::fs::File) -> std::io::Result<PathBuf> {
    Err(std::io::Error::other("unsupported platform"))
}

/// Opens `path` for reading without blocking on a FIFO or device (reads of a regular file are not
/// affected by the flag).
fn open_nonblocking(path: &Path) -> std::io::Result<std::fs::File> {
    let mut o = std::fs::OpenOptions::new();
    o.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32);
    }
    o.open(path)
}

enum Source {
    Bytes(Vec<u8>),
    /// The file opened once by `check` (and verified); copied from this handle, never by path.
    File(std::fs::File),
}

struct Pending {
    name: String,
    mime: String,
    size: u64,
    source: Source,
}

/// The file extension of an image type the board shows (and `FrontendReadImage` reads); other
/// types become file elements.
fn image_ext(mime: &str) -> Option<&'static str> {
    match mime {
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

/// Checks every input before anything is written: one too large or unreadable file refuses all.
fn check(input: AttachmentInput, allowed: Option<&Allowed>) -> anyhow::Result<Pending> {
    let (name, mime, size, source) = match input {
        AttachmentInput::Data { name, mime, data } => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data.trim())
                .map_err(|e| crate::error::invalid(format!("{name}: invalid base64 data ({e})")))?;
            let mime = mime.trim().to_ascii_lowercase();
            let mime = if mime.is_empty() || mime == "application/octet-stream" { crate::attachments::guess_mime(Path::new(&name)).to_owned() } else { mime };
            (name, mime, bytes.len() as u64, Source::Bytes(bytes))
        }
        AttachmentInput::Path { path } => {
            // Opening a FIFO or device could block: refuse non-files before opening, and open
            // without blocking (a FIFO swapped in meanwhile); the handle is checked again below.
            if std::fs::metadata(&path).is_ok_and(|m| !m.is_file()) {
                return Err(crate::error::invalid(format!("{path} is not a file")));
            }
            let file = open_nonblocking(Path::new(&path)).map_err(|e| {
                let hint = allowed.map(|a| format!("; a source must be a file in {}", a.describe())).unwrap_or_default();
                crate::error::invalid(format!("{path}: {e}{hint}"))
            })?;
            let p = match (fd_path(&file), allowed) {
                (Ok(p), _) => Ok(p),
                (Err(e), Some(_)) => Err(e),
                (Err(_), None) => std::fs::canonicalize(&path),
            };
            let p = p.map_err(|e| crate::error::invalid(format!("{path}: {e}")))?;
            if let Some(a) = allowed.filter(|a| !a.contains(&p)) {
                return Err(crate::error::policy_denied(format!("{path} is outside the allowed folders: {}", a.describe())));
            }
            let meta = file.metadata()?;
            if !meta.is_file() {
                return Err(crate::error::invalid(format!("{path} is not a file")));
            }
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.clone());
            (name, crate::attachments::guess_mime(&p).to_owned(), meta.len(), Source::File(file))
        }
    };
    let (max, what) = if image_ext(&mime).is_some() { (MAX_IMAGE, "images") } else { (MAX_FILE, "files") };
    if size > max {
        return Err(crate::error::invalid(format!("{name} is too large: {what} can be at most {} MB", max / 1024 / 1024)));
    }
    Ok(Pending { name, mime, size, source })
}

/// The stored name: the last part of `name` in safe characters, and for an image the extension of
/// its type, so `FrontendReadImage` (which goes by extension) reads it.
fn stored_name(name: &str, mime: &str) -> String {
    let safe = crate::attachments::safe_name(name.rsplit(['/', '\\']).next().unwrap_or(name));
    match image_ext(mime) {
        Some(ext) if crate::attachments::guess_mime(Path::new(&safe)) != mime => format!("{safe}.{ext}"),
        _ => safe,
    }
}

/// `name` in `dir` when free, else `stem-2.ext`, `stem-3.ext`, ...: never an existing file.
fn free_name(dir: &Path, name: &str) -> anyhow::Result<String> {
    if std::fs::symlink_metadata(dir.join(name)).is_err() {
        return Ok(name.to_owned());
    }
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| name.to_owned());
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..MAX_SUFFIX)
        .map(|n| format!("{stem}-{n}{ext}"))
        .find(|n| std::fs::symlink_metadata(dir.join(n)).is_err())
        .ok_or_else(|| crate::error::invalid(format!("too many files named {name}")))
}

/// Copies `files` into `<frontend root>/<dir>/` and describes each copy (path relative to
/// `frontend/`). Refuses all when one is too large (images 20 MB, other files 100 MB) or cannot be
/// read. The caller checks `dir` and serializes writes to `frontend/`.
pub(crate) fn add(root: &Path, dir: &str, files: Vec<AttachmentInput>) -> anyhow::Result<Vec<AddedFile>> {
    add_in(root, dir, files, None)
}

/// `add`, with Path inputs limited to `allowed` when given.
fn add_in(root: &Path, dir: &str, files: Vec<AttachmentInput>, allowed: Option<&Allowed>) -> anyhow::Result<Vec<AddedFile>> {
    if files.is_empty() {
        return Err(crate::error::invalid("no files"));
    }
    let pending = files.into_iter().map(|f| check(f, allowed)).collect::<anyhow::Result<Vec<_>>>()?;
    let rel = dir;
    let dir = root.join(rel);
    std::fs::create_dir_all(&dir)?;
    let mut out = Vec::new();
    for Pending { name, mime, size, source } in pending {
        let stored = free_name(&dir, &stored_name(&name, &mime))?;
        let dest = dir.join(&stored);
        let image = image_ext(&mime).is_some();
        let dims = match &source {
            Source::Bytes(bytes) => {
                crate::fsutil::write_atomic(&dest, bytes)?;
                image.then(|| image_size(bytes)).flatten()
            }
            Source::File(src) => {
                // From the verified handle; the size cap holds even if the file grew since `check`.
                let max = if image { MAX_IMAGE } else { MAX_FILE };
                let copied = (|| -> std::io::Result<Vec<u8>> {
                    let mut dst = std::fs::OpenOptions::new().write(true).create_new(true).open(&dest)?;
                    let mut src = src.take(max + 1);
                    let n = std::io::copy(&mut src, &mut dst)?;
                    if n > max {
                        return Err(std::io::Error::other("file grew past the size limit"));
                    }
                    Ok(if image { std::fs::read(&dest)? } else { Vec::new() })
                })();
                match copied {
                    Ok(bytes) => image.then(|| image_size(&bytes)).flatten(),
                    Err(e) => {
                        let _ = std::fs::remove_file(&dest);
                        return Err(e.into());
                    }
                }
            }
        };
        out.push(AddedFile { path: format!("{rel}/{stored}"), name, size, mime, natural_w: dims.map(|d| d.0), natural_h: dims.map(|d| d.1) });
    }
    Ok(out)
}

/// Stores image `bytes` (PNG, JPEG, GIF or WebP, `mime`) in `<root>/<rel>/` as
/// `<first 16 hex digits of its sha256>.<ext>`. A file of that name with the same bytes is kept as
/// it is (nothing is written); any other is replaced. `name` is the name the image had. The caller
/// checks `rel` and serializes writes to `frontend/`.
pub(crate) fn store_image(root: &Path, rel: &str, name: String, mime: &str, bytes: &[u8]) -> anyhow::Result<AddedFile> {
    use sha2::{Digest, Sha256};
    let ext = image_ext(mime).ok_or_else(|| crate::error::invalid(format!("{name}: {mime} is not an image type the board shows")))?;
    let size = bytes.len() as u64;
    if size > MAX_IMAGE {
        return Err(crate::error::invalid(format!("{name} is too large: images can be at most {} MB", MAX_IMAGE / 1024 / 1024)));
    }
    let hash = format!("{:x}", Sha256::digest(bytes));
    let stored = format!("{}.{ext}", &hash[..16]);
    let dir = root.join(rel);
    std::fs::create_dir_all(&dir)?;
    let dest = dir.join(&stored);
    let same = std::fs::symlink_metadata(&dest).is_ok_and(|m| m.is_file() && m.len() == size) && std::fs::read(&dest).is_ok_and(|b| b == bytes);
    if !same {
        crate::fsutil::write_atomic(&dest, bytes)?;
    }
    let dims = image_size(bytes);
    Ok(AddedFile { path: format!("{rel}/{stored}"), name, size, mime: mime.to_owned(), natural_w: dims.map(|d| d.0), natural_h: dims.map(|d| d.1) })
}

fn be16(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from(u16::from_be_bytes(b.get(i..i + 2)?.try_into().ok()?)))
}

fn le16(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from(u16::from_le_bytes(b.get(i..i + 2)?.try_into().ok()?)))
}

fn le24(b: &[u8], i: usize) -> Option<u32> {
    let s = b.get(i..i + 3)?;
    Some(u32::from(s[0]) | (u32::from(s[1]) << 8) | (u32::from(s[2]) << 16))
}

/// Width and height of a PNG, GIF, JPEG or WebP from its header, as shown (a JPEG's EXIF rotation
/// by 90 degrees swaps them). None when the bytes are not one of these or are cut.
pub(crate) fn image_size(b: &[u8]) -> Option<(u32, u32)> {
    let size = if b.starts_with(b"\x89PNG\r\n\x1a\n") && b.get(12..16) == Some(b"IHDR") {
        let w = u32::from_be_bytes(b.get(16..20)?.try_into().ok()?);
        let h = u32::from_be_bytes(b.get(20..24)?.try_into().ok()?);
        (w, h)
    } else if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        (le16(b, 6)?, le16(b, 8)?)
    } else if b.starts_with(&[0xFF, 0xD8]) {
        return jpeg_size(b);
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        match b.get(12..16)? {
            b"VP8 " => (le16(b, 26)? & 0x3FFF, le16(b, 28)? & 0x3FFF),
            b"VP8L" => {
                let s = b.get(21..25)?;
                let (b0, b1, b2, b3) = (u32::from(s[0]), u32::from(s[1]), u32::from(s[2]), u32::from(s[3]));
                (1 + (((b1 & 0x3F) << 8) | b0), 1 + (((b3 & 0x0F) << 10) | (b2 << 2) | ((b1 & 0xC0) >> 6)))
            }
            b"VP8X" => (1 + le24(b, 24)?, 1 + le24(b, 27)?),
            _ => return None,
        }
    } else {
        return None;
    };
    (size.0 > 0 && size.1 > 0).then_some(size)
}

/// A JPEG's size from its first frame header (SOF), swapped when its EXIF orientation turns it.
fn jpeg_size(b: &[u8]) -> Option<(u32, u32)> {
    let mut i = 2;
    let mut turned = false;
    loop {
        while *b.get(i)? != 0xFF {
            i += 1;
        }
        while *b.get(i)? == 0xFF {
            i += 1;
        }
        let marker = *b.get(i)?;
        i += 1;
        // Markers without a length.
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if marker == 0xD9 || marker == 0xDA {
            return None;
        }
        let len = be16(b, i)? as usize;
        if marker == 0xE1 && b.get(i + 2..i + 8) == Some(b"Exif\0\0") {
            turned = exif_turned(b.get(i + 8..i + len).unwrap_or(&[])).unwrap_or(false);
        }
        if (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
            let (h, w) = (be16(b, i + 3)?, be16(b, i + 5)?);
            if w == 0 || h == 0 {
                return None;
            }
            return Some(if turned { (h, w) } else { (w, h) });
        }
        i += len;
    }
}

/// Whether a TIFF block's orientation tag (0x0112) turns the image by 90 degrees (values 5 to 8).
fn exif_turned(t: &[u8]) -> Option<bool> {
    let le = match t.get(0..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let u16_at = |i: usize| if le { le16(t, i) } else { be16(t, i) };
    let u32_at = |i: usize| -> Option<usize> {
        let s: [u8; 4] = t.get(i..i + 4)?.try_into().ok()?;
        Some((if le { u32::from_le_bytes(s) } else { u32::from_be_bytes(s) }) as usize)
    };
    let ifd = u32_at(4)?;
    let count = u16_at(ifd)? as usize;
    for n in 0..count {
        let e = ifd + 2 + n * 12;
        if u16_at(e)? == 0x0112 {
            return Some((5..=8).contains(&u16_at(e + 8)?));
        }
    }
    Some(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{ErrorCode, HarnessError};

    fn code(e: anyhow::Error) -> ErrorCode {
        HarnessError::from(e).code
    }

    fn data(name: &str, mime: &str, bytes: &[u8]) -> AttachmentInput {
        AttachmentInput::Data { name: name.into(), mime: mime.into(), data: base64::engine::general_purpose::STANDARD.encode(bytes) }
    }

    /// A PNG header of `w` x `h` (enough for `image_size`).
    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        b.extend(w.to_be_bytes());
        b.extend(h.to_be_bytes());
        b.extend([8, 6, 0, 0, 0]);
        b
    }

    const DIR: &str = "canvas/files";

    fn add(root: &Path, files: Vec<AttachmentInput>) -> anyhow::Result<Vec<AddedFile>> {
        super::add(root, DIR, files)
    }

    fn listing(root: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(root.join(DIR)).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn sources_are_checked_on_the_opened_file() {
        let ws = tempfile::tempdir().unwrap();
        let out = tempfile::tempdir().unwrap();
        let sess = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        std::fs::write(ws.path().join("ok.txt"), b"ok").unwrap();
        std::fs::write(out.path().join("secret.txt"), b"no").unwrap();
        // A directory link in the middle of the path, as an Agent could swap in after a name check.
        std::os::unix::fs::symlink(out.path(), ws.path().join("dir")).unwrap();
        let allowed = Allowed::new(vec![("the Workspace", ws.path().to_path_buf()), ("the Session Directory", sess.path().to_path_buf())]);
        let path = |p: PathBuf| vec![AttachmentInput::Path { path: p.display().to_string() }];
        let got = add_in(root.path(), DIR, path(ws.path().join("ok.txt")), Some(&allowed)).unwrap();
        assert_eq!(std::fs::read(root.path().join(&got[0].path)).unwrap(), b"ok");
        let e = add_in(root.path(), DIR, path(ws.path().join("dir/secret.txt")), Some(&allowed)).unwrap_err();
        assert_eq!(code(e), ErrorCode::PolicyDenied);
        let e = add_in(root.path(), DIR, path(out.path().join("secret.txt")), Some(&allowed)).unwrap_err();
        assert_eq!(code(e), ErrorCode::PolicyDenied);
        assert_eq!(listing(root.path()), ["ok.txt"]);
    }

    #[test]
    fn files_are_copied_with_their_facts() {
        let root = tempfile::tempdir().unwrap();
        let src = tempfile::tempdir().unwrap();
        let doc = src.path().join("Plan v2.pdf");
        std::fs::write(&doc, b"%PDF-1").unwrap();
        let out = add(root.path(), vec![data("shot.png", "image/png", &png(800, 600)), AttachmentInput::Path { path: doc.display().to_string() }]).unwrap();
        assert_eq!(out.len(), 2);
        let (img, file) = (&out[0], &out[1]);
        assert_eq!((img.path.as_str(), img.name.as_str(), img.mime.as_str()), ("canvas/files/shot.png", "shot.png", "image/png"));
        assert_eq!((img.natural_w, img.natural_h, img.size), (Some(800), Some(600), png(1, 1).len() as u64));
        assert_eq!((file.path.as_str(), file.name.as_str(), file.mime.as_str()), ("canvas/files/Plan_v2.pdf", "Plan v2.pdf", "application/pdf"));
        assert_eq!((file.natural_w, file.natural_h, file.size), (None, None, 6));
        assert_eq!(std::fs::read(root.path().join("canvas/files/Plan_v2.pdf")).unwrap(), b"%PDF-1");
        assert!(doc.exists(), "the original stays");
    }

    #[test]
    fn a_name_clash_gets_a_suffix_and_never_overwrites() {
        let root = tempfile::tempdir().unwrap();
        let first = add(root.path(), vec![data("a.png", "image/png", &png(1, 1))]).unwrap();
        let next =
            add(root.path(), vec![data("a.png", "image/png", &png(2, 2)), data("a.png", "image/png", &png(3, 3)), data("notes", "text/plain", b"x")]).unwrap();
        let again = add(root.path(), vec![data("notes", "text/plain", b"y")]).unwrap();
        let paths: Vec<&str> = first.iter().chain(&next).chain(&again).map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["canvas/files/a.png", "canvas/files/a-2.png", "canvas/files/a-3.png", "canvas/files/notes", "canvas/files/notes-2"]);
        assert_eq!(listing(root.path()), ["a-2.png", "a-3.png", "a.png", "notes", "notes-2"]);
        assert_eq!(std::fs::read(root.path().join("canvas/files/a.png")).unwrap(), png(1, 1), "the first file is unchanged");
        assert_eq!(std::fs::read(root.path().join("canvas/files/notes")).unwrap(), b"x");
    }

    #[test]
    fn a_stored_image_is_named_by_its_content_and_stored_once() {
        let root = tempfile::tempdir().unwrap();
        let store = |name: &str, bytes: &[u8]| store_image(root.path(), DIR, name.into(), "image/png", bytes);
        let a = store("cover.png", &png(4, 3)).unwrap();
        assert!(a.path.starts_with("canvas/files/") && a.path.ends_with(".png"), "{}", a.path);
        assert_eq!(a.path.len(), "canvas/files/".len() + 16 + ".png".len());
        assert_eq!((a.name.as_str(), a.mime.as_str(), a.size, a.natural_w, a.natural_h), ("cover.png", "image/png", png(1, 1).len() as u64, Some(4), Some(3)));
        let written = std::fs::metadata(root.path().join(&a.path)).unwrap().modified().unwrap();
        // The same bytes under another name: the same file, not rewritten.
        let again = store("other.png", &png(4, 3)).unwrap();
        assert_eq!(again.path, a.path);
        assert_eq!(std::fs::metadata(root.path().join(&a.path)).unwrap().modified().unwrap(), written);
        let b = store("cover.png", &png(5, 5)).unwrap();
        assert_ne!(b.path, a.path);
        assert_eq!(listing(root.path()).len(), 2);
        // A damaged file of that name is replaced.
        std::fs::write(root.path().join(&b.path), b"cut").unwrap();
        assert_eq!(store("cover.png", &png(5, 5)).unwrap().path, b.path);
        assert_eq!(std::fs::read(root.path().join(&b.path)).unwrap(), png(5, 5));
        assert_eq!(code(store_image(root.path(), DIR, "x.svg".into(), "image/svg+xml", b"<svg/>").unwrap_err()), ErrorCode::Invalid);
    }

    #[test]
    fn names_are_made_safe_and_images_get_their_extension() {
        let root = tempfile::tempdir().unwrap();
        let out = add(root.path(), vec![data("../../evil.png", "image/png", &png(1, 1)), data("Screenshot", "image/png", &png(1, 1)), data("x.bin", "", b"1")])
            .unwrap();
        let paths: Vec<&str> = out.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["canvas/files/evil.png", "canvas/files/Screenshot.png", "canvas/files/x.bin"]);
        assert_eq!(out[2].mime, "application/octet-stream");
        // SVG and other image types are files: the board does not draw them as images.
        let svg = add(root.path(), vec![data("d.svg", "image/svg+xml", b"<svg/>")]).unwrap();
        assert_eq!((svg[0].natural_w, svg[0].path.as_str()), (None, "canvas/files/d.svg"));
    }

    #[test]
    fn size_limits_refuse_everything() {
        let root = tempfile::tempdir().unwrap();
        let src = tempfile::tempdir().unwrap();
        // Sparse files: the size is checked before anything is read.
        let big_png = src.path().join("big.png");
        std::fs::File::create(&big_png).unwrap().set_len(MAX_IMAGE + 1).unwrap();
        let big_zip = src.path().join("big.zip");
        std::fs::File::create(&big_zip).unwrap().set_len(MAX_FILE + 1).unwrap();
        let ok_zip = src.path().join("ok.zip");
        std::fs::File::create(&ok_zip).unwrap().set_len(MAX_IMAGE + 1).unwrap();
        let path = |p: &Path| AttachmentInput::Path { path: p.display().to_string() };

        let e = add(root.path(), vec![data("a.png", "image/png", &png(1, 1)), path(&big_png)]).unwrap_err();
        assert!(e.to_string().contains("big.png is too large: images can be at most 20 MB"), "{e}");
        assert_eq!(code(e), ErrorCode::Invalid);
        let e = add(root.path(), vec![path(&big_zip)]).unwrap_err();
        assert!(e.to_string().contains("big.zip is too large: files can be at most 100 MB"), "{e}");
        assert!(!root.path().join(DIR).exists(), "nothing was written");

        // A file the size of a too-large image is fine when it is not an image.
        assert_eq!(add(root.path(), vec![path(&ok_zip)]).unwrap()[0].size, MAX_IMAGE + 1);
        assert_eq!(code(add(root.path(), vec![]).unwrap_err()), ErrorCode::Invalid);
        assert_eq!(code(add(root.path(), vec![path(&src.path().join("missing.png"))]).unwrap_err()), ErrorCode::Invalid);
    }

    #[test]
    fn frontends_add_files_below_a_folder_of_their_own() {
        for ok in ["canvas/files", "canvas/files/x.png", "a", "notes/img"] {
            assert!(in_added_area(ok), "{ok}");
        }
        for bad in ["", ".", "../x", "canvas/../x", "/abs", "tools/render_ui", "files/a.png", "./canvas"] {
            assert!(!in_added_area(bad), "{bad}");
        }
    }

    #[test]
    fn sources_must_be_inside_the_workspace_or_session_dir() {
        let base = tempfile::tempdir().unwrap();
        let ws = base.path().join("ws");
        let sd = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(ws.join("docs")).unwrap();
        std::fs::write(ws.join("docs/a.png"), b"x").unwrap();
        std::fs::write(sd.path().join("b.txt"), b"y").unwrap();
        let secret = base.path().join("secret.txt");
        std::fs::write(&secret, b"z").unwrap();
        std::os::unix::fs::symlink(&secret, ws.join("docs/link.txt")).unwrap();
        let allowed = Allowed::new(vec![("the Workspace", ws.clone()), ("the Session Directory", sd.path().to_path_buf())]);
        let ok = |s: &str| {
            let root = tempfile::tempdir().unwrap();
            let input = AttachmentInput::Path { path: source_path(&ws, s).display().to_string() };
            add_in(root.path(), DIR, vec![input], Some(&allowed)).map(|f| f[0].name.clone())
        };
        assert_eq!(ok("docs/a.png").unwrap(), "a.png");
        assert_eq!(ok(&ws.join("docs/a.png").display().to_string()).unwrap(), "a.png");
        assert_eq!(ok(&sd.path().join("b.txt").display().to_string()).unwrap(), "b.txt");
        for bad in ["docs/link.txt", "../secret.txt", "docs/../../secret.txt", &secret.display().to_string()] {
            let e = ok(bad).unwrap_err();
            assert!(e.to_string().contains("Workspace") && e.to_string().contains("Session Directory"), "{bad}: {e}");
            assert_eq!(code(e), ErrorCode::PolicyDenied, "{bad}");
        }
        assert_eq!(code(ok("docs/missing.png").unwrap_err()), ErrorCode::Invalid);
    }

    #[test]
    fn image_sizes_come_from_headers() {
        assert_eq!(image_size(&png(640, 480)), Some((640, 480)));
        assert_eq!(image_size(b"GIF89a\x20\x03\x58\x02rest"), Some((800, 600)));
        // JPEG: SOI, an APP0, then SOF0 with height 300 and width 400.
        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00];
        jpg.extend([0xFF, 0xC0, 0x00, 0x11, 0x08, 0x01, 0x2C, 0x01, 0x90]);
        assert_eq!(image_size(&jpg), Some((400, 300)));
        // The same with an EXIF orientation of 6 (turned 90 degrees): shown as 300 x 400.
        let tiff: Vec<u8> = [b"MM\0\x2a\0\0\0\x08".as_slice(), &[0, 1], &[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0]].concat();
        let app1: Vec<u8> = [b"Exif\0\0".as_slice(), &tiff].concat();
        let mut turned = vec![0xFF, 0xD8, 0xFF, 0xE1];
        turned.extend(((app1.len() + 2) as u16).to_be_bytes());
        turned.extend(&app1);
        turned.extend([0xFF, 0xC0, 0x00, 0x11, 0x08, 0x01, 0x2C, 0x01, 0x90]);
        assert_eq!(image_size(&turned), Some((300, 400)));
        // WebP VP8X: canvas 1024 x 512 stored minus one.
        let mut webp = b"RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0".to_vec();
        webp.extend([0xFF, 0x03, 0x00, 0xFF, 0x01, 0x00]);
        assert_eq!(image_size(&webp), Some((1024, 512)));
        // Not an image, or cut short.
        assert_eq!(image_size(b"hello"), None);
        assert_eq!(image_size(&png(640, 480)[..18]), None);
        assert_eq!(image_size(&[0xFF, 0xD8, 0xFF]), None);
    }
}
