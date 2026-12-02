//! Frontend manifests and Frontend Tool types.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct FrontendManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    /// Guidance for the Agent about this Frontend (its `instructions.md`), sent in `<harness_context>`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(default)]
    pub frontend_tools: Vec<FrontendToolDecl>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct FrontendToolDecl {
    pub name: String,
    pub description: String,
    #[specta(type = specta_typescript::Unknown)]
    pub input_schema: Json,
    /// The Frontend answers the call: the result goes back to the Agent, nothing goes in the Session Log.
    #[serde(default)]
    pub replies: bool,
    /// What a call that `replies` does: `read` (the default) or `write` (it changes the Frontend's
    /// state, e.g. `canvas_edit`). The Permission Policy judges it as that kind of request.
    #[serde(default, skip_serializing_if = "FrontendToolEffect::is_read")]
    pub effect: FrontendToolEffect,
}

/// What a Frontend Tool that `replies` does (`FrontendToolDecl::effect`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum FrontendToolEffect {
    /// Reads only: authorized as kind `read`.
    #[default]
    Read,
    /// Changes the Frontend's own state: authorized as kind `frontend_tool`, as `render_ui` is.
    Write,
}

impl FrontendToolEffect {
    fn is_read(&self) -> bool {
        *self == Self::Read
    }
}

/// A Frontend's answer to a `FrontendRequest`. `error` makes it a tool error for the Agent; else
/// the Agent gets `text` then `image`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
pub struct FrontendAnswer {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<FrontendImage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// A file a Frontend added (`FrontendAddFiles`), e.g. one dropped on the canvas.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AddedFile {
    /// Relative to `frontend/`, in the folder it was added to.
    pub path: String,
    /// The original file name.
    pub name: String,
    /// Bytes.
    #[specta(type = specta_typescript::Number)]
    pub size: u64,
    pub mime: String,
    /// An image's size in px as shown (PNG, JPEG, GIF, WebP); null for other files or an unreadable header.
    pub natural_w: Option<u32>,
    pub natural_h: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct FrontendImage {
    pub mime: String,
    /// Base64 (standard alphabet, no `data:` prefix).
    pub data: String,
}
