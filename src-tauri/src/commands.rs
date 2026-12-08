//! Typed IPC commands. Every command is `async` so Tauri runs it off the main
//! thread; the blocking LLM HTTP calls additionally go through `spawn_blocking`.

use std::str::FromStr;

use serde::Serialize;
use tauri::{AppHandle, State};

use taskbud_core::{
    llm::{LlmClient, LlmConfig},
    models::*,
    secret,
    settings::Settings,
    update::UpdateView,
    CoreError,
};

use crate::{update, AppState};

/// Run a blocking call on the thread pool and flatten the join result.
async fn blocking<T: Send + 'static>(
    f: Box<dyn FnOnce() -> Result<T, CoreError> + Send + 'static>,
) -> Result<T, CoreError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| CoreError::Llm(format!("background task failed: {e}")))?
}

// ------------------------------------------------------------------- tasks

#[tauri::command]
pub async fn list_tasks(
    state: State<'_, AppState>,
    include_archived: Option<bool>,
) -> Result<Vec<Task>, CoreError> {
    state.db.list_tasks(include_archived.unwrap_or(false))
}

#[tauri::command]
pub async fn create_task(
    state: State<'_, AppState>,
    input: CreateTaskInput,
) -> Result<TaskResult, CoreError> {
    state.db.create_task(input)
}

#[tauri::command]
pub async fn update_task(
    state: State<'_, AppState>,
    id: String,
    patch: UpdateTaskInput,
) -> Result<UpdateTaskResult, CoreError> {
    state.db.update_task(&id, patch)
}

/// Returns every id that was removed (the task plus its descendants).
#[tauri::command]
pub async fn delete_task(state: State<'_, AppState>, id: String) -> Result<Vec<String>, CoreError> {
    state.db.delete_task(&id)
}

#[tauri::command]
pub async fn move_task(
    state: State<'_, AppState>,
    input: MoveTaskInput,
) -> Result<TaskResult, CoreError> {
    state.db.move_task(input)
}

#[tauri::command]
pub async fn search_tasks(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<Task>, CoreError> {
    state.db.search(&query, limit.unwrap_or(50))
}

// ---------------------------------------------------------------- settings

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<Settings, CoreError> {
    Ok(state.settings())
}

#[tauri::command]
pub async fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<Settings, CoreError> {
    let mut settings = settings;
    settings.llm.normalize();
    if !matches!(settings.theme.as_str(), "system" | "light" | "dark") {
        settings.theme = "system".into();
    }
    if tauri_plugin_global_shortcut::Shortcut::from_str(&settings.hotkey).is_err() {
        return Err(CoreError::Validation(format!(
            "invalid shortcut {:?} — use Tauri accelerator syntax, e.g. Alt+Q, Ctrl+Shift+Space",
            settings.hotkey
        )));
    }
    // Hold the settings lock across hotkey re-registration and file persistence
    // so concurrent saves cannot race on `settings.json.tmp` or leave memory
    // out of sync with disk.
    let mut guard = state.settings.lock().map_err(|_| CoreError::Poisoned)?;
    let prev_hotkey = guard.hotkey.clone();
    if prev_hotkey != settings.hotkey {
        crate::reregister_hotkey(&app, &prev_hotkey, &settings.hotkey)?;
    }
    if let Err(e) = settings.save(&state.settings_path) {
        if prev_hotkey != settings.hotkey {
            let _ = crate::reregister_hotkey(&app, &settings.hotkey, &prev_hotkey);
        }
        return Err(e);
    }
    *guard = settings.clone();
    Ok(settings)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyStatus {
    pub configured: bool,
    /// `keychain` | `env` | `none`
    pub source: &'static str,
    pub is_local: bool,
}

#[tauri::command]
pub async fn api_key_status(
    state: State<'_, AppState>,
    provider: Option<String>,
) -> Result<ApiKeyStatus, CoreError> {
    let saved_llm = state.settings().llm;
    let is_local = saved_llm.is_local();
    let provider = provider
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .unwrap_or(saved_llm.provider);
    let source = secret::api_key_source(&provider)?;
    Ok(ApiKeyStatus {
        configured: source != "none",
        source,
        is_local,
    })
}

#[tauri::command]
pub async fn set_api_key(
    state: State<'_, AppState>,
    key: String,
    provider: Option<String>,
) -> Result<(), CoreError> {
    let provider = provider
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| state.settings().llm.provider);
    secret::set_api_key(&provider, &key)
}

#[tauri::command]
pub async fn clear_api_key(
    state: State<'_, AppState>,
    provider: Option<String>,
) -> Result<(), CoreError> {
    let provider = provider
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| state.settings().llm.provider);
    secret::delete_api_key(&provider)
}

#[tauri::command]
pub async fn llm_presets() -> Result<Vec<LlmConfig>, CoreError> {
    Ok(LlmConfig::presets())
}

// --------------------------------------------------------------------- ai

/// Connectivity check. Pass unsaved `config`/`api_key` to test from the settings
/// dialog before saving.
#[tauri::command]
pub async fn test_llm(
    state: State<'_, AppState>,
    config: Option<LlmConfig>,
    api_key: Option<String>,
) -> Result<String, CoreError> {
    let saved = state.settings();
    let mut cfg = config.unwrap_or(saved.llm);
    // Normalise before deciding whether this is a loopback server, or a base
    // URL with stray whitespace could forward a cloud key to localhost.
    cfg.normalize();
    if cfg.base_url.is_empty() {
        return Err(CoreError::Validation("base URL is required".into()));
    }
    let key = match api_key.filter(|k| !k.trim().is_empty()) {
        Some(k) => k,
        None if cfg.is_local() => String::new(),
        None => secret::get_api_key(&cfg.provider)?.unwrap_or_default(),
    };
    if cfg.model.is_empty() {
        return Err(CoreError::Validation("model is required".into()));
    }
    let client = LlmClient::new(cfg, key);
    blocking(Box::new(move || client.ping())).await
}

/// Model ids the configured endpoint offers. Pass unsaved `config`/`api_key`
/// to list them from the settings dialog before saving.
#[tauri::command]
pub async fn list_models(
    state: State<'_, AppState>,
    config: Option<LlmConfig>,
    api_key: Option<String>,
) -> Result<Vec<String>, CoreError> {
    let saved = state.settings();
    let mut cfg = config.unwrap_or(saved.llm);
    // Normalise before deciding whether this is a loopback server, or a base
    // URL with stray whitespace could forward a cloud key to localhost.
    cfg.normalize();
    if cfg.base_url.is_empty() {
        return Err(CoreError::Validation("base URL is required".into()));
    }
    let key = match api_key.filter(|k| !k.trim().is_empty()) {
        Some(k) => k,
        None if cfg.is_local() => String::new(),
        None => secret::get_api_key(&cfg.provider)?.unwrap_or_default(),
    };
    let client = LlmClient::new(cfg, key);
    blocking(Box::new(move || client.list_models())).await
}

// ---------------------------------------------------------------- updates

#[tauri::command]
pub async fn get_update_state(state: State<'_, AppState>) -> Result<UpdateView, CoreError> {
    Ok(taskbud_core::update::view(&state.update_state()))
}

/// The settings dialog's "Check for updates": the answer arrives through the
/// `taskbud:update` event.
#[tauri::command]
pub async fn check_for_updates(app: AppHandle) {
    update::check_in_background(&app);
}

/// The settings dialog's "Install update vX": runs the official installer,
/// which stops and relaunches this process.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), CoreError> {
    tauri::async_runtime::spawn_blocking(move || update::install_in_background(&app))
        .await
        .map_err(|e| {
            CoreError::Update(format!("starting the update installer did not finish: {e}"))
        })?
}
