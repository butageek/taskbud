//! Taskbud desktop shell (Tauri 2). Thin layer around `taskbud-core`:
//! windows, tray, global hotkey, and typed IPC commands.

mod commands;
mod tray;
mod update;

use std::{path::PathBuf, sync::Mutex};

use taskbud_core::{
    db::Db, llm::LlmClient, secret, settings::Settings, update::UpdateState, CoreError,
};
use tauri::{webview::PageLoadEvent, AppHandle, Emitter, Manager, RunEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub struct AppState {
    pub db: Db,
    pub settings_path: PathBuf,
    pub settings: Mutex<Settings>,
    /// The last known updater state (`update.rs` owns the transitions).
    pub update: Mutex<UpdateState>,
}

impl AppState {
    pub fn settings(&self) -> Settings {
        self.settings.lock().map(|s| s.clone()).unwrap_or_default()
    }

    pub fn update_state(&self) -> UpdateState {
        self.update.lock().map(|s| s.clone()).unwrap_or_default()
    }

    pub fn set_update_state(&self, state: UpdateState) {
        if let Ok(mut slot) = self.update.lock() {
            *slot = state;
        }
    }

    /// Build an LLM client from the saved provider config + keychain key.
    pub fn llm_client(&self) -> Result<LlmClient, CoreError> {
        let cfg = self.settings().llm;
        // Never forward a saved cloud API key (e.g. OpenAI) to a local server
        // preset like Ollama/LM Studio that shares `provider = "openai"`.
        let key = if cfg.is_local() {
            String::new()
        } else {
            secret::get_api_key(&cfg.provider)?.unwrap_or_default()
        };
        Ok(LlmClient::new(cfg, key))
    }
}

/// The providers whose API key may live in the OS keychain (see `settings.rs`).
const KEY_PROVIDERS: [&str; 2] = ["openai", "anthropic"];

/// `TASKBUD_TRACE=<file>`: append lifecycle events to a file. The release build
/// has no console, so this is how installer/updater issues get diagnosed in the
/// field; unset, it costs one `env::var_os` per event.
fn trace(msg: impl std::fmt::Display) {
    use std::io::Write;
    if let Some(path) = std::env::var_os("TASKBUD_TRACE") {
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
        {
            let _ = writeln!(f, "{} {msg}", chrono::Local::now().format("%H:%M:%S%.3f"));
        }
    }
}

/// Remove every API key Taskbud stored in the OS credential store — the
/// uninstaller's `--forget-keys` path.
pub fn forget_keys() -> usize {
    let mut removed = 0;
    for provider in KEY_PROVIDERS {
        match secret::delete_api_key(provider) {
            Ok(()) => {
                log::info!("removed the {provider} API key");
                removed += 1;
            }
            Err(e) => log::warn!("could not remove the {provider} API key: {e}"),
        }
    }
    removed
}

/// A second launch (Start menu, the installer) hands its arguments to the
/// primary instance and exits. `--quit` is the installer's and uninstaller's
/// clean stop — the tray's own Quit, icon removed, no ghost left behind.
fn second_launch(app: &AppHandle, args: &[String]) {
    trace(format!("second_launch args={args:?}"));
    let do_forget = args.iter().any(|a| a == "--forget-keys");
    let do_quit = args.iter().any(|a| a == "--quit");
    if do_forget {
        forget_keys();
    }
    if do_quit {
        quit(app, "--quit");
    }
    if !do_forget && !do_quit {
        show_main(app);
    }
}

/// The one way the app exits on purpose: lets the window-state plugin save and
/// removes the tray icon through Tauri's normal exit path.
pub(crate) fn quit(app: &AppHandle, why: &str) {
    trace(format!("exit requested ({why})"));
    app.exit(0);
    trace("app.exit returned");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    let args: Vec<String> = std::env::args().skip(1).collect();
    trace(format!("starting pid={} args={args:?}", std::process::id()));

    // `taskbud.exe --forget-keys` with no instance running: clear the keychain
    // entries and exit without ever building a window.
    if args.iter().any(|a| a == "--forget-keys") && !args.iter().any(|a| a == "--quit") {
        forget_keys();
        return;
    }

    let on_event = |_app: &AppHandle, event: RunEvent| {
        if let RunEvent::ExitRequested { code, .. } = &event {
            trace(format!("RunEvent::ExitRequested code={code:?}"));
        }
        if matches!(event, RunEvent::Exit) {
            trace(format!("RunEvent::Exit pid={}", std::process::id()));
        }
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            second_launch(app, &args)
        }))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                // Don't persist visibility: launching the app must always show the window,
                // even if it was last hidden to the tray.
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        log::info!("quick capture hotkey");
                        show_main(app);
                        let _ = app.emit("quick-capture", ());
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            commands::list_tasks,
            commands::create_task,
            commands::update_task,
            commands::delete_task,
            commands::move_task,
            commands::search_tasks,
            commands::get_settings,
            commands::save_settings,
            commands::llm_presets,
            commands::api_key_status,
            commands::set_api_key,
            commands::clear_api_key,
            commands::test_llm,
            commands::ai_breakdown,
            commands::get_update_state,
            commands::check_for_updates,
            commands::install_update,
        ])
        .setup(move |app| {
            // If `--quit` reached `setup`, no primary instance was running
            // (single-instance would have forwarded and exited before here).
            // Exit immediately without opening the DB, tray, or window.
            if args.iter().any(|a| a == "--quit") {
                if args.iter().any(|a| a == "--forget-keys") {
                    forget_keys();
                }
                quit(app.handle(), "--quit (no running instance)");
                return Ok(());
            }
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let settings = Settings::load(&dir.join("settings.json"))?;
            let hotkey = settings.hotkey.clone();
            let db = Db::open(&dir.join("taskbud.db"))?;
            log::info!("data dir: {}", dir.display());
            app.manage(AppState {
                db,
                settings_path: dir.join("settings.json"),
                settings: Mutex::new(settings),
                update: Mutex::new(UpdateState::default()),
            });
            tray::setup(app.handle(), &hotkey)?;
            register_hotkey(app.handle())?;
            update::startup_check(app.handle());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // Safety net in case the window was never shown (window-state plugin).
            // Wait for Finished so dark mode paints before reveal, and skip if
            // we are exiting early (e.g. `--quit` with no primary instance).
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            if webview.app_handle().try_state::<AppState>().is_none() {
                return;
            }
            let w = webview.window();
            if !w.is_visible().unwrap_or(true) {
                let _ = w.show();
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                trace("CloseRequested");
                let close_to_tray = window
                    .app_handle()
                    .try_state::<AppState>()
                    .map(|s| s.settings().close_to_tray)
                    .unwrap_or(true);
                if close_to_tray && tray::exists(window.app_handle()) {
                    log::info!("hiding to tray");
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Taskbud")
        .run(on_event);
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        if !w.is_visible().unwrap_or(true) {
            let _ = w.show();
        }
        let _ = w.set_focus();
    } else {
        log::error!("main window not found");
    }
}

fn register_hotkey(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let accel = app.state::<AppState>().settings().hotkey;
    let gs = app.global_shortcut();
    match gs.register(accel.as_str()) {
        Ok(()) => log::info!("registered global shortcut {accel}"),
        Err(e) => log::warn!(
            "could not register global shortcut {accel}: {e} (quick capture still available from the tray)"
        ),
    }
    Ok(())
}

pub fn reregister_hotkey(app: &AppHandle, prev: &str, next: &str) -> Result<(), CoreError> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if let Err(e) = gs.register(next) {
        if !prev.is_empty() {
            let _ = gs.register(prev);
        }
        return Err(CoreError::Validation(format!(
            "could not register shortcut {next:?}: {e}"
        )));
    }
    Ok(())
}
