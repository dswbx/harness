//! A Session's Frontend: Frontend Tool outputs, items and errors, requests to the windows, the
//! `frontend/` files and the Session State.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use super::Session;
use crate::api::{EventKind, ThreadId};

/// Most errors kept per Frontend Tool item, and the longest message (bytes).
pub const MAX_FRONTEND_ERRORS: usize = 5;
pub const MAX_FRONTEND_ERROR_LEN: usize = 300;

/// A live Frontend Tool item (`frontend_items`): its latest input, and when that call was logged.
#[derive(Debug, Clone)]
pub struct FrontendItem {
    pub tool: String,
    pub id: String,
    pub input: serde_json::Value,
    pub ts_ms: i64,
    /// The Thread of its latest call.
    pub thread: Option<ThreadId>,
    /// Its latest call's copied images: src -> path relative to `frontend/`.
    pub files: std::collections::BTreeMap<String, String>,
    /// The user's title and icon for it (`PanelEdited`); they win over the Agent's `input.title`.
    pub title: Option<String>,
    pub icon: Option<String>,
}

impl FrontendItem {
    /// The title to show: the user's, else the Agent's `title`.
    pub fn display_title(&self) -> Option<&str> {
        self.title.as_deref().or_else(|| self.input.get("title").and_then(|v| v.as_str()))
    }

    /// The icon to show: the user's, else the Agent's `icon`.
    pub fn display_icon(&self) -> Option<&str> {
        self.icon.as_deref().or_else(|| self.input.get("icon").and_then(|v| v.as_str()))
    }
}

/// Longest user title of a panel, in characters.
const MAX_PANEL_TITLE: usize = 80;

/// The Frontend Tool that shows panels, and so Shared Artifacts.
pub const RENDER_UI: &str = "render_ui";

/// A `FrontendError` not cleared yet.
#[derive(Debug, Clone)]
pub struct FrontendErrorEntry {
    pub seq: u64,
    pub thread: ThreadId,
    pub tool: String,
    pub item: String,
    pub message: String,
}

/// How long a Frontend Tool that `replies` waits for a window.
const FRONTEND_REQUEST_TIMEOUT: Duration = Duration::from_secs(60);

/// A Frontend request waiting for its answer: who waits, and whether a window took it on.
struct Waiting {
    tx: tokio::sync::oneshot::Sender<crate::api::FrontendAnswer>,
    claimed: bool,
}

/// Frontend requests waiting for their answer: request id -> who waits.
#[derive(Default)]
pub(super) struct FrontendRequests(parking_lot::Mutex<HashMap<String, Waiting>>);

/// Removes a request from `FrontendRequests` when the wait ends in any way, also when the future is dropped.
struct PendingFrontendRequest<'a>(&'a FrontendRequests, String);

impl Drop for PendingFrontendRequest<'_> {
    fn drop(&mut self) {
        self.0.0.lock().remove(&self.1);
    }
}

impl FrontendRequests {
    /// Adds a request, calls `emit` with its id, and waits for the answer.
    async fn wait(&self, timeout: Duration, emit: impl FnOnce(String)) -> anyhow::Result<crate::api::FrontendAnswer> {
        let request_id = uuid::Uuid::now_v7().to_string();
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.0.lock().insert(request_id.clone(), Waiting { tx, claimed: false });
        let _pending = PendingFrontendRequest(self, request_id.clone());
        emit(request_id);
        match tokio::time::timeout(timeout, rx).await {
            Ok(answer) => Ok(answer?),
            Err(_) => Err(crate::error::timeout("No app window answered in time. The window may be closed or the Mac asleep.")),
        }
    }

    /// True for the first claim of a waiting request only: that window answers it, the others
    /// leave it. False for an unknown id (answered, timed out, or never made).
    fn claim(&self, request_id: &str) -> bool {
        self.0.lock().get_mut(request_id).is_some_and(|w| !std::mem::replace(&mut w.claimed, true))
    }

    /// The first answer wins; later ones and unknown ids do nothing.
    fn answer(&self, request_id: &str, answer: crate::api::FrontendAnswer) {
        if let Some(w) = self.0.lock().remove(request_id) {
            let _ = w.tx.send(answer);
        }
    }
}

impl Session {
    /// The Session's Frontend.
    pub fn frontend(&self) -> Option<crate::api::FrontendManifest> {
        let id = self.meta.lock().frontend_id.clone();
        self.shared.frontends.read().iter().find(|f| f.id == id).cloned()
    }

    /// Frontend Tools of the Session's Frontend.
    pub fn frontend_tools(&self) -> Vec<crate::api::FrontendToolDecl> {
        let id = self.meta.lock().frontend_id.clone();
        self.shared.frontends.read().iter().find(|f| f.id == id).map(|f| f.frontend_tools.clone()).unwrap_or_default()
    }

    /// Asks the Session's windows to answer a Frontend Tool call (`FrontendToolDecl::replies`) the
    /// Agent of `thread` made.
    pub async fn request_frontend(&self, thread: &ThreadId, tool: &str, input: serde_json::Value) -> anyhow::Result<crate::api::FrontendAnswer> {
        let last_seq = self.log.last_seq()?;
        let turn_id = self.log.thread_running_turn(thread)?;
        let frontend_id = self.meta.lock().frontend_id.clone();
        self.frontend_requests
            .wait(FRONTEND_REQUEST_TIMEOUT, |request_id| {
                self.shared.app_events.emit(crate::api::AppEvent::FrontendRequest {
                    session_id: self.id(),
                    request_id,
                    thread_id: thread.clone(),
                    turn_id,
                    frontend_id,
                    tool: tool.to_owned(),
                    input,
                    last_seq,
                    // Before the wait starts: the core stops waiting a little after this, never before.
                    expires_at_ms: Some(crate::log::now_ms().saturating_add(FRONTEND_REQUEST_TIMEOUT.as_millis() as i64)),
                });
            })
            .await
    }

    /// A window takes on a Frontend request before it answers: true for the first window only, so
    /// exactly one runs the Frontend's handler (a `canvas_edit` applies once). A window that claims
    /// and then closes leaves the Agent waiting until the request times out.
    pub fn claim_frontend_request(&self, request_id: &str) -> bool {
        self.frontend_requests.claim(request_id)
    }

    pub fn answer_frontend_request(&self, request_id: &str, answer: crate::api::FrontendAnswer) {
        self.frontend_requests.answer(request_id, answer);
    }

    /// Stores a validated Frontend Tool call under `frontend/tools/<tool>/<call id>.json` and
    /// logs it. Returns the path relative to `frontend/`.
    pub fn write_frontend_tool_output(
        &self,
        thread: &ThreadId,
        tool: &str,
        input: serde_json::Value,
        files: std::collections::BTreeMap<String, String>,
    ) -> anyhow::Result<String> {
        let call_id = uuid::Uuid::now_v7().to_string();
        let rel = format!("tools/{tool}/{call_id}.json");
        let path = self.dir.join("frontend").join(&rel);
        std::fs::create_dir_all(crate::fsutil::parent_of(&path)?)?;
        std::fs::write(&path, serde_json::to_vec_pretty(&input)?)?;
        self.log.append(Some(thread.clone()), EventKind::FrontendToolOutput { tool: tool.to_owned(), call_id, path: rel.clone(), input, files })?;
        Ok(rel)
    }

    /// The Session's `frontend/` directory, created if missing. It must be a real directory (not
    /// a link) inside the Session Directory.
    pub(crate) fn frontend_root(&self) -> anyhow::Result<PathBuf> {
        let root = self.dir.join("frontend");
        std::fs::create_dir_all(&root)?;
        let plain = std::fs::symlink_metadata(&root)?.file_type().is_dir();
        let inside = matches!((root.canonicalize(), self.dir.canonicalize()), (Ok(r), Ok(d)) if r == d.join("frontend"));
        anyhow::ensure!(plain && inside, "the Frontend's directory is not a plain directory of the Session");
        Ok(root)
    }

    /// A path inside `frontend/`; refuses absolute paths and `..`, and a path whose resolved real
    /// location (symbolic links followed; for a missing path its nearest existing ancestor) is not
    /// below the real `frontend/` directory.
    pub(crate) fn frontend_path(&self, rel: &str) -> anyhow::Result<PathBuf> {
        let p = Path::new(rel);
        if !p.components().all(|c| matches!(c, std::path::Component::Normal(_) | std::path::Component::CurDir)) {
            return Err(crate::error::policy_denied(format!("{rel} is outside the Frontend's directory")));
        }
        let root = self.frontend_root()?;
        let path = root.join(p);
        if p.components().all(|c| matches!(c, std::path::Component::CurDir)) {
            return Ok(path);
        }
        if crate::fsutil::resolve_below_via_ancestor(&root, &path).is_none() {
            return Err(crate::error::policy_denied(format!("{rel} is outside the Frontend's directory")));
        }
        Ok(path)
    }

    /// The Session State (ADR 0015); `{}` before the first change.
    pub fn state(&self) -> anyhow::Result<serde_json::Value> {
        match std::fs::read(self.dir.join("state.json")) {
            Ok(b) => Ok(serde_json::from_slice(&b)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::json!({})),
            Err(e) => Err(e.into()),
        }
    }

    /// Applies `ops` to the Session State (all or nothing), stores it and logs `StateChanged`.
    pub fn patch_state(&self, thread: Option<ThreadId>, ops: Vec<crate::api::StatePatchOp>, by: crate::api::StateWriter) -> anyhow::Result<serde_json::Value> {
        if ops.is_empty() {
            return Err(crate::error::invalid("no operations"));
        }
        let _guard = self.state_lock.lock();
        let next = crate::state::apply(&self.state()?, &ops)?;
        crate::fsutil::write_atomic(&self.dir.join("state.json"), &serde_json::to_vec_pretty(&next)?)?;
        self.log.append(thread, EventKind::StateChanged { ops, by })?;
        drop(_guard);
        self.mark_used();
        Ok(next)
    }

    /// Frontend Tool calls that named an `id` and were not removed since (`remove: true`), in the
    /// order first seen: the live items a Frontend shows (e.g. `render_ui` slots), latest input each.
    pub fn frontend_items(&self) -> anyhow::Result<Vec<Arc<FrontendItem>>> {
        self.log.frontend_items()
    }

    /// Logs `PanelEdited` for a live `render_ui` item: the user's title (trimmed, whitespace
    /// collapsed, at most `MAX_PANEL_TITLE` characters) and icon. Empty values are `None`; both
    /// `None` go back to the Agent's. Refuses a Shared Artifact item (rename it with
    /// `RenameSharedArtifact`).
    pub fn edit_panel(&self, item_id: &str, title: Option<String>, icon: Option<String>) -> anyhow::Result<()> {
        let item = self.live_panel(item_id)?;
        if item.input.get("source").and_then(|v| v.as_str()).and_then(crate::shared::reference).is_some() {
            return Err(crate::error::invalid(format!("{item_id} is a shared artifact: rename it with RenameSharedArtifact")));
        }
        let title =
            title.map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_PANEL_TITLE).collect::<String>()).filter(|t| !t.is_empty());
        let icon = icon.map(|i| i.trim().chars().take(40).collect::<String>()).filter(|i| !i.is_empty());
        self.log.append(None, EventKind::PanelEdited { tool: RENDER_UI.to_owned(), id: item_id.to_owned(), title, icon })?;
        Ok(())
    }

    /// Deletes a live `render_ui` item: logs `PanelDeleted`, then removes its file in `panels/` when
    /// it has one (best effort, a failure is only logged). A symbolic link is unlinked, never followed;
    /// a source that is invalid or leads outside `panels/` keeps its file; so does one another live
    /// item still names. Refuses a Shared Artifact item (detach it instead).
    pub fn delete_panel(&self, item_id: &str) -> anyhow::Result<()> {
        let item = self.live_panel(item_id)?;
        let source = item.input.get("source").and_then(|v| v.as_str()).map(str::to_owned);
        if source.as_deref().is_some_and(|s| crate::shared::reference(s).is_some()) {
            return Err(crate::error::invalid(format!("{item_id} is a shared artifact: detach it instead")));
        }
        self.log.append(None, EventKind::PanelDeleted { tool: RENDER_UI.to_owned(), id: item_id.to_owned() })?;
        if let Some(source) = source
            && let Err(e) = self.remove_panel_file(&source)
        {
            tracing::warn!("deleting the file of panel {item_id}: {e:#}");
        }
        Ok(())
    }

    /// Removes the entry `source` names in `panels/`, unless another live panel names the same one.
    fn remove_panel_file(&self, source: &str) -> anyhow::Result<()> {
        let dir = self.panels_dir();
        let Ok(entry) = crate::panels::entry_path(&dir, source) else { return Ok(()) };
        for other in self.frontend_items()? {
            if other.tool != RENDER_UI {
                continue;
            }
            let Some(s) = other.input.get("source").and_then(|v| v.as_str()) else { continue };
            if crate::shared::reference(s).is_none() && crate::panels::entry_path(&dir, s).is_ok_and(|e| e == entry) {
                return Ok(());
            }
        }
        if std::fs::symlink_metadata(&entry).is_ok_and(|m| m.is_file() || m.file_type().is_symlink()) {
            std::fs::remove_file(&entry)?;
        }
        Ok(())
    }

    fn live_panel(&self, item_id: &str) -> anyhow::Result<Arc<FrontendItem>> {
        self.frontend_item(RENDER_UI, item_id)?.ok_or_else(|| crate::error::not_found(format!("no {RENDER_UI} item with id {item_id:?}")))
    }

    /// One live Frontend Tool item by tool and id.
    pub fn frontend_item(&self, tool: &str, id: &str) -> anyhow::Result<Option<Arc<FrontendItem>>> {
        self.log.frontend_item(tool, id)
    }

    /// Errors the UI reported for Frontend Tool items (`FrontendError`) and not cleared since, oldest
    /// first: a new call with the item's id, or its removal, clears them.
    pub fn frontend_errors(&self) -> anyhow::Result<Vec<FrontendErrorEntry>> {
        Ok(self.log.frontend_state()?.1)
    }

    /// Logs `FrontendError` for a live item (its `id`, or the call id of a call without one), on
    /// the Thread that made it. Ignores items that are gone, repeats of a current error, and more
    /// than `MAX_FRONTEND_ERRORS` per item; cuts long messages.
    pub fn report_frontend_error(&self, tool: &str, item: &str, message: &str) -> anyhow::Result<()> {
        let mut message = message.trim().to_owned();
        if message.is_empty() {
            return Err(crate::error::invalid("message is required"));
        }
        if message.len() > MAX_FRONTEND_ERROR_LEN {
            message.truncate(message.floor_char_boundary(MAX_FRONTEND_ERROR_LEN));
            message.push('…');
        }
        let Some((thread, current)) = self.log.frontend_item_errors(tool, item)? else { return Ok(()) };
        if current.len() >= MAX_FRONTEND_ERRORS || current.contains(&message) {
            return Ok(());
        }
        self.log.append(Some(thread), EventKind::FrontendError { tool: tool.to_owned(), item: item.to_owned(), message })?;
        Ok(())
    }

    pub fn frontend_dir(&self) -> PathBuf {
        self.dir.join("frontend")
    }

    pub fn frontend_read_image(&self, rel: &str) -> anyhow::Result<(String, String)> {
        use base64::Engine;
        let p = self.frontend_path(rel)?;
        let mime = crate::attachments::guess_mime(&p);
        if !crate::attachments::is_image(mime) {
            return Err(crate::error::invalid(format!("{rel} is not an image")));
        }
        Ok((mime.to_owned(), base64::engine::general_purpose::STANDARD.encode(std::fs::read(&p)?)))
    }

    /// Writes a file in `frontend/` and returns its hash. With `base_hash`, refuses (`conflict`)
    /// when the file's hash is no longer it (`""`: the file must not exist).
    pub fn frontend_write(&self, rel: &str, content: &str, base_hash: Option<&str>) -> anyhow::Result<String> {
        let path = self.frontend_path(rel)?;
        if rel.trim().is_empty() {
            return Err(crate::error::invalid("path is required"));
        }
        let _guard = self.frontend_write_lock.lock();
        if let Some(base) = base_hash
            && base != read_hashed(&path)?.1
        {
            return Err(crate::error::conflict(format!("{rel} changed elsewhere: reload it")));
        }
        std::fs::create_dir_all(crate::fsutil::parent_of(&path)?)?;
        crate::fsutil::write_atomic(&path, content.as_bytes())?;
        drop(_guard);
        self.mark_used();
        Ok(hash(content))
    }

    /// Writes a panel source file as the user, e.g. a canvas note (ADR 0023); `name` is checked as
    /// for `PanelSourceRead`. Refused (`conflict`) when `base_hash` is set and the file's hash is no
    /// longer it (empty: the file must not exist). Returns the new hash.
    pub fn panel_source_write(&self, name: &str, content: &str, base_hash: Option<&str>) -> anyhow::Result<String> {
        if content.len() as u64 > crate::panels::MAX_BYTES {
            return Err(crate::error::invalid(format!("source {name:?} would be larger than 1 MB")));
        }
        let path = crate::panels::source_path(&self.panels_dir(), name)?;
        let _guard = self.frontend_write_lock.lock();
        if let Some(base) = base_hash
            && base != read_hashed(&path)?.1
        {
            return Err(crate::error::conflict(format!("{name} changed elsewhere: reload it")));
        }
        std::fs::create_dir_all(crate::fsutil::parent_of(&path)?)?;
        crate::fsutil::write_atomic(&path, content.as_bytes())?;
        drop(_guard);
        self.mark_used();
        Ok(hash(content))
    }

    /// A file in `frontend/` and its hash; `(None, "")` when it does not exist. Starts watching
    /// `frontend/` so windows hear of changes (`FrontendFileChanged`).
    pub fn frontend_read(&self, rel: &str) -> anyhow::Result<(Option<String>, String)> {
        let path = self.frontend_path(rel)?;
        self.watch_frontend();
        read_hashed(&path)
    }

    /// Starts the watch on `frontend/` once; a failure is only logged (windows still re-read on focus).
    pub(super) fn watch_frontend(&self) {
        let mut watch = self.frontend_watch.lock();
        if watch.is_some() {
            return;
        }
        let dir = match self.frontend_root() {
            Ok(d) => d,
            Err(e) => return tracing::warn!("watching frontend/ of {}: {e:#}", self.dir.display()),
        };
        let shared = self.shared.clone();
        let session_id = self.id();
        let emit = move |path: String| shared.app_events.emit(crate::api::AppEvent::FrontendFileChanged { session_id: session_id.clone(), path });
        let accept = |name: &str| (!is_temp_file(name)).then(|| name.to_owned());
        match crate::panels::watch_with(&dir, crate::panels::DEBOUNCE, accept, emit) {
            Ok(w) => *watch = Some(w),
            Err(e) => tracing::warn!("watching {}: {e:#}", dir.display()),
        }
    }

    pub fn frontend_list(&self, rel: &str) -> anyhow::Result<Vec<String>> {
        let root = self.frontend_root()?;
        let start = self.frontend_path(rel)?;
        let mut out = Vec::new();
        let mut stack = vec![start];
        while let Some(dir) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&dir) else { continue };
            for e in entries.flatten() {
                let p = e.path();
                // Links are listed as entries, never walked into.
                let is_dir = e.file_type().is_ok_and(|t| t.is_dir());
                if is_dir {
                    stack.push(p);
                } else if let Ok(r) = p.strip_prefix(&root) {
                    out.push(r.display().to_string());
                }
            }
        }
        out.sort();
        Ok(out)
    }
}

#[cfg(test)]
mod frontend_request_tests {
    use super::*;

    #[tokio::test]
    async fn a_timeout_or_a_dropped_wait_removes_the_request() {
        let requests = FrontendRequests::default();
        let err = requests.wait(Duration::from_millis(1), |_| {}).await.unwrap_err();
        assert_eq!(err.to_string(), "No app window answered in time. The window may be closed or the Mac asleep.");
        assert!(requests.0.lock().is_empty());

        let wait = requests.wait(Duration::from_secs(60), |_| {});
        assert!(tokio::time::timeout(Duration::from_millis(1), wait).await.is_err());
        assert!(requests.0.lock().is_empty());
    }

    #[tokio::test]
    async fn only_the_first_claim_wins_and_a_claimed_request_still_times_out() {
        let requests = FrontendRequests::default();
        let id = parking_lot::Mutex::new(String::new());
        let err = requests
            .wait(Duration::from_millis(50), |r| {
                *id.lock() = r.clone();
                assert!(requests.claim(&r), "the first claim");
                assert!(!requests.claim(&r), "a second window");
            })
            .await
            .unwrap_err();
        // The claiming window never answered (it closed): the wait still ends.
        assert!(err.to_string().starts_with("No app window answered in time"), "{err}");
        assert!(!requests.claim(&id.lock()), "gone after the timeout");
        assert!(!requests.claim("unknown"));
    }

    #[tokio::test]
    async fn a_claimed_request_takes_its_answer() {
        let requests = std::sync::Arc::new(FrontendRequests::default());
        let r2 = requests.clone();
        let answer = requests
            .wait(Duration::from_secs(5), move |id| {
                assert!(r2.claim(&id));
                r2.answer(&id, crate::api::FrontendAnswer { text: Some("ok".into()), ..Default::default() });
            })
            .await
            .unwrap();
        assert_eq!(answer.text.as_deref(), Some("ok"));
        assert!(requests.0.lock().is_empty());
    }
}

/// sha256 of `content` (hex).
fn hash(content: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(content.as_bytes()))
}

/// A file's text and hash; `(None, "")` when it does not exist.
fn read_hashed(path: &Path) -> anyhow::Result<(Option<String>, String)> {
    match std::fs::read_to_string(path) {
        Ok(c) => {
            let h = hash(&c);
            Ok((Some(c), h))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((None, String::new())),
        Err(e) => Err(e.into()),
    }
}

/// A temp file of `fsutil::write_atomic` (`<name>.tmp<pid>-<n>`): not a change of its own.
fn is_temp_file(name: &str) -> bool {
    let leaf = name.rsplit('/').next().unwrap_or(name);
    leaf.rsplit_once(".tmp").is_some_and(|(_, rest)| {
        rest.split_once('-').is_some_and(|(pid, n)| !pid.is_empty() && !n.is_empty() && pid.bytes().chain(n.bytes()).all(|b| b.is_ascii_digit()))
    })
}

#[cfg(test)]
mod tests {
    use super::is_temp_file;

    #[test]
    fn temp_files_of_write_atomic_are_skipped() {
        assert!(is_temp_file("canvas.json.tmp123-0"));
        assert!(is_temp_file("sub/a.tmp1-22"));
        assert!(!is_temp_file("canvas.json"));
        assert!(!is_temp_file("notes.tmp"));
        assert!(!is_temp_file("a.tmpx-1"));
    }
}
