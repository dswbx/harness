//! A Session's App definitions (ADR 0035): logged as `AppDefined` / `AppRemoved`, folded by the log.

use std::path::{Component, Path, PathBuf};

use super::Session;
use crate::api::{AppDef, AppFolder, EventKind};

/// The Session's own folder for Apps the Agent builds, in the Session Directory.
pub const DIR: &str = "apps";

/// What `define_app` takes; the id comes from the name.
pub struct NewApp {
    pub name: String,
    pub command: Option<String>,
    /// `true`: below the primary Workspace Folder; `false`: below the Session's `apps/` folder.
    pub workspace: bool,
    /// Relative folder; default: the App's id in `apps/`, the Workspace Folder itself.
    pub path: Option<String>,
    pub port: Option<u16>,
    pub env: std::collections::BTreeMap<String, String>,
    /// A View opens its panel (when the App is new).
    pub open: bool,
}

/// `My Todo app` -> `my-todo-app`; `app` when nothing is left.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').chars().take(40).collect::<String>();
    if out.is_empty() { "app".to_owned() } else { out }
}

/// A relative folder with no `..`: refused otherwise.
fn relative(path: &str) -> anyhow::Result<&Path> {
    let p = Path::new(path);
    anyhow::ensure!(
        p.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir)),
        crate::error::invalid(format!("path {path:?} must be relative, without `..`"))
    );
    Ok(p)
}

impl Session {
    /// Where the Agent builds Apps unless told otherwise; made on first use.
    pub fn apps_dir(&self) -> PathBuf {
        let dir = self.dir.join(DIR);
        if !dir.exists() {
            let _ = std::fs::create_dir_all(&dir);
        }
        dir
    }

    /// The App definitions, in order first defined.
    pub fn apps(&self) -> anyhow::Result<Vec<AppDef>> {
        self.log.apps()
    }

    pub fn app(&self, id: &str) -> anyhow::Result<AppDef> {
        self.apps()?.into_iter().find(|a| a.id == id).ok_or_else(|| crate::error::not_found(format!("unknown app {id}")))
    }

    /// Logs `AppDefined`; returns the definition and whether the App is new. An App of the same
    /// id is changed in place. `created` (a View opens it) only for a new App and `open`.
    pub fn define_app(&self, new: NewApp) -> anyhow::Result<(AppDef, bool)> {
        anyhow::ensure!(!new.name.trim().is_empty(), crate::error::invalid("name is required"));
        anyhow::ensure!(
            new.command.as_deref().is_some_and(|c| !c.trim().is_empty()) || new.port.is_some(),
            crate::error::invalid("give a command, or the port of a server that runs already")
        );
        let id = slug(&new.name);
        let path = new.path.unwrap_or_default();
        relative(&path)?;
        let folder = if new.workspace { AppFolder::Workspace { path } } else { AppFolder::Session { path } };
        let app = AppDef { id, name: new.name.trim().to_owned(), command: new.command.filter(|c| !c.trim().is_empty()), folder, port: new.port, env: new.env };
        let new_app = !self.apps()?.iter().any(|a| a.id == app.id);
        self.app_folder(&app)?;
        self.log.append(None, EventKind::AppDefined { app: app.clone(), created: new_app && new.open })?;
        Ok((app, new_app))
    }

    /// Logs `AppRemoved`.
    pub fn remove_app(&self, id: &str) -> anyhow::Result<()> {
        self.app(id)?;
        self.log.append(None, EventKind::AppRemoved { id: id.to_owned() })?;
        Ok(())
    }

    /// The App's folder, made when missing.
    pub fn app_folder(&self, app: &AppDef) -> anyhow::Result<PathBuf> {
        let dir = self.app_folder_path(app)?;
        std::fs::create_dir_all(&dir)?;
        Ok(dir)
    }

    /// Where the App runs (it may not exist yet); refused outside `apps/` or the Workspace Folder.
    pub fn app_folder_path(&self, app: &AppDef) -> anyhow::Result<PathBuf> {
        let (root, path) = match &app.folder {
            AppFolder::Session { path } if path.is_empty() => (self.apps_dir(), app.id.clone()),
            AppFolder::Session { path } => (self.apps_dir(), path.clone()),
            AppFolder::Workspace { path } => (PathBuf::from(self.meta().folder), path.clone()),
        };
        let rel = relative(&path)?;
        let dir = if rel.components().all(|c| c == Component::CurDir) {
            root.canonicalize()?
        } else {
            crate::fsutil::resolve_below_via_ancestor(&root, &root.join(rel))
                .ok_or_else(|| crate::error::policy_denied(format!("path {path:?} leads outside {}", root.display())))?
        };
        Ok(dir)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn slugs() {
        use super::slug;
        assert_eq!([slug("My Todo app"), slug("  --x__y  "), slug("!!!"), slug("Ünï")], ["my-todo-app", "x-y", "app", "n"]);
    }
}
