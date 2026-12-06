//! `taskbud-core` — platform-independent domain logic for Taskbud.
//!
//! Kept free of Tauri/OS dependencies so it can be unit-tested anywhere; the
//! `src-tauri` crate is a thin shell (windows, tray, hotkeys, IPC) around it.

pub mod db;
pub mod error;
pub mod llm;
pub mod models;
pub mod ordering;
pub mod secret;
pub mod settings;
pub mod update;

pub use error::{CoreError, Result};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_round_trip() {
        let dir = std::env::temp_dir().join(format!("taskbud-test-{}", uuid::Uuid::new_v4()));
        let path = dir.join("settings.json");
        let s = settings::Settings {
            theme: "dark".into(),
            ..settings::Settings::default()
        };
        s.save(&path).unwrap();
        assert_eq!(settings::Settings::load(&path).unwrap().theme, "dark");
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(
            settings::Settings::load(&path).unwrap(),
            settings::Settings::default()
        );
    }
}
