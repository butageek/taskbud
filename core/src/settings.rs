//! Non-secret app settings persisted as pretty JSON in the app data directory.
//! API keys never live here — see [`crate::secret`].

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::{
    error::{CoreError, Result},
    llm::LlmConfig,
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub llm: LlmConfig,
    /// `system` | `light` | `dark`
    pub theme: String,
    /// Global quick-capture accelerator (Tauri syntax, e.g. `Alt+Q`).
    pub hotkey: String,
    /// Hide the main window to the tray instead of quitting on close.
    pub close_to_tray: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            llm: LlmConfig::default(),
            theme: "system".into(),
            hotkey: "Alt+Q".into(),
            close_to_tray: true,
        }
    }
}

impl Settings {
    pub fn load(path: &Path) -> Result<Self> {
        let text = match std::fs::read_to_string(path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => return Err(CoreError::Io(e)),
        };
        match serde_json::from_str(&text) {
            Ok(s) => Ok(s),
            Err(e) => {
                log::warn!("settings file corrupt ({e}); using defaults");
                Ok(Self::default())
            }
        }
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let text = serde_json::to_string_pretty(self)?;
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, text)?;
        std::fs::rename(&tmp, path)?;
        Ok(())
    }
}
