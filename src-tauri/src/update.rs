//! The in-app updater's shell side (AGENTS.md "Updates"): the startup check,
//! the events that carry its state to the webview, and the in-place upgrade.
//!
//! Taskbud ships as a zip on GitHub Releases, so applying an update reuses the
//! official `tools/install.ps1` (the README one-liner) instead of an HTTP/zip
//! dependency tree: this module spawns PowerShell, which downloads and runs
//! the installer; the installer stops this process at its replace step
//! (`taskbud.exe --quit`, see the script) and relaunches it. If the installer
//! exits while this process is still alive, it gave up before that point
//! (download failed, …) and the settings dialog says so next to the version.
//!
//! The pure parts — tag parsing, the version compare, the states and the
//! strings — live in `taskbud_core::update`, where `cargo test` covers them on
//! Linux CI; this module is the part that needs a desktop.

use std::path::{Path, PathBuf};
use std::time::Duration;

use taskbud_core::{
    update::{self, UpdateState, CURRENT, INSTALL_DIR},
    CoreError,
};
use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

/// Event: the updater's state moved (payload: `taskbud_core::update::UpdateView`).
pub const UPDATE_EVENT: &str = "taskbud:update";
/// Check for a newer release after startup (the settings dialog can check
/// again at any time).
pub const CHECK_UPDATES: bool = true;
/// Lets the app settle before the first check.
pub const STARTUP_DELAY: Duration = Duration::from_secs(3);

const INSTALLER_URL: &str =
    "https://raw.githubusercontent.com/butageek/taskbud/main/tools/install.ps1";

/// One check three seconds after the tray is up, on its own thread.
pub fn startup_check(app: &AppHandle) {
    if !CHECK_UPDATES {
        return;
    }
    let app = app.clone();
    if let Err(e) = std::thread::Builder::new()
        .name("taskbud-update-startup".into())
        .spawn(move || {
            std::thread::sleep(STARTUP_DELAY);
            check_in_background(&app);
        })
    {
        log::warn!("cannot start the update check thread: {e}");
    }
}

/// One check, on a background thread: `Checking`, then the outcome. The state
/// lands in the store and is emitted as [`UPDATE_EVENT`] for the settings
/// dialog and the startup toast.
pub fn check_in_background(app: &AppHandle) {
    // Atomically claim the check transition so a startup check or rapid click
    // never spawns duplicate probes or clobbers an active install.
    if let Some(app_state) = app.try_state::<AppState>() {
        let Ok(mut slot) = app_state.update.lock() else {
            return;
        };
        if matches!(*slot, UpdateState::Checking | UpdateState::Installing(_)) {
            return;
        }
        *slot = UpdateState::Checking;
    }
    let _ = app.emit(UPDATE_EVENT, update::view(&UpdateState::Checking));

    let handle = app.clone();
    let spawned = std::thread::Builder::new()
        .name("taskbud-update-check".into())
        .spawn(move || {
            let state = match update::latest_release_tag() {
                Ok(tag) => update::classify(&tag, update::CURRENT),
                Err(e) => UpdateState::Failed(e.to_string()),
            };
            set(&handle, state);
        });
    if let Err(e) = spawned {
        set(
            app,
            UpdateState::Failed(format!("cannot start the update check: {e}")),
        );
    }
}

/// Kick off the in-place upgrade: spawn the official installer, which stops
/// this process at its replace step and relaunches it — this process is
/// expected to disappear before the installer exits. If the installer exits
/// while we are still alive it gave up before that point, so the state becomes
/// [`UpdateState::InstallFailed`] and the settings dialog points at the log.
pub fn install_in_background(app: &AppHandle) -> Result<(), CoreError> {
    // Atomically claim the Installing state under the lock so double-clicks
    // cannot spawn two installers at once.
    let version = {
        let app_state = app.state::<AppState>();
        let mut slot = app_state.update.lock().map_err(|_| CoreError::Poisoned)?;
        let version = match &*slot {
            UpdateState::Available(v) | UpdateState::InstallFailed(v) => v.clone(),
            UpdateState::Installing(_) => {
                return Err(CoreError::Update(
                    "an update is already being installed".into(),
                ))
            }
            _ => return Err(CoreError::Update("no update is available".into())),
        };
        *slot = UpdateState::Installing(version.clone());
        version
    };
    let _ = app.emit(
        UPDATE_EVENT,
        update::view(&UpdateState::Installing(version.clone())),
    );
    let (log, mut child) = match spawn_installer(&version) {
        Ok(spawned) => spawned,
        Err(e) => return install_failed(app, &version, &update_log_path(), e),
    };
    let waited_version = version.clone();
    let thread_log = log.clone();
    let handle = app.clone();
    let waited = std::thread::Builder::new()
        .name("taskbud-update-install".into())
        .spawn(move || {
            let status = child.wait();
            log::warn!(
                "update installer exited early ({status:?}) — see {}",
                thread_log.display()
            );
            // Still alive: the installer never reached its replace step.
            set(&handle, UpdateState::InstallFailed(waited_version));
        });
    if let Err(e) = waited {
        return install_failed(
            app,
            &version,
            &log,
            format!("cannot wait for the update installer: {e}"),
        );
    }
    Ok(())
}

/// Store the new state, then tell the webview. Emitting while the state lock
/// is held would let a slow webview block a check.
fn set(app: &AppHandle, state: UpdateState) {
    if let Some(app_state) = app.try_state::<AppState>() {
        app_state.set_update_state(state.clone());
    }
    let _ = app.emit(UPDATE_EVENT, update::view(&state));
}

/// An install attempt that did not get off the ground: the reason goes into
/// `update.log` (the dialog points there) and the state says the install did
/// not complete, so the click is answered instead of only logged.
fn install_failed(
    app: &AppHandle,
    version: &str,
    log: &Path,
    reason: String,
) -> Result<(), CoreError> {
    log::warn!(
        "update to v{version} did not start: {reason} — see {}",
        log.display()
    );
    if let Some(parent) = log.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut out) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log)
    {
        use std::io::Write;
        let _ = writeln!(
            out,
            "=== Taskbud {CURRENT}: update to v{version} did not start — {reason} ==="
        );
    }
    set(app, UpdateState::InstallFailed(version.to_string()));
    Err(CoreError::Update(reason))
}

/// The PowerShell handed to `-Command`: download the official installer to a
/// unique temp file and run it as a file, removing the file afterwards.
/// Download-then-run-as-file rather than the README's `irm … | iex`, because
/// `iex` cannot run a script with a `param()` block under Windows PowerShell
/// 5.1 — the fallback when `pwsh` is missing. `-UseBasicParsing` keeps that
/// 5.1 fallback away from its Internet Explorer DOM parser (Server Core).
pub fn installer_script() -> String {
    [
        "$ErrorActionPreference = 'Stop'",
        "$p = Join-Path (Resolve-Path -LiteralPath $env:TEMP).Path ('taskbud-install-' + [guid]::NewGuid().ToString('N') + '.ps1')",
        &format!(
            "try {{ irm {INSTALLER_URL} -UseBasicParsing -OutFile $p; & $p }} \
             finally {{ try {{ Remove-Item -LiteralPath $p -ErrorAction SilentlyContinue }} catch {{ }} }}"
        ),
    ]
    .join("; ")
}

/// `pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command <script>`
/// — the README one-liner, hidden and non-interactive. The shell itself is
/// resolved per platform in [`shell`].
pub fn installer_args() -> Vec<String> {
    vec![
        "-NoProfile".into(),
        "-NonInteractive".into(),
        "-ExecutionPolicy".into(),
        "Bypass".into(),
        "-Command".into(),
        installer_script(),
    ]
}

/// Where the installer's transcript goes: `%LOCALAPPDATA%\Taskbud\update.log`
/// (next to the exe; the uninstaller removes the install dir).
pub fn update_log_path() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(INSTALL_DIR)
        .join("update.log")
}

/// PowerShell 7 if it is on `PATH` (or in its default install location — this
/// process' environment may predate the installer adding it), else Windows
/// PowerShell 5.1, which every Windows machine has. Always an absolute path
/// when one is known: a bare name would let a planted `pwsh.exe` in the
/// working directory hijack the call.
#[cfg(windows)]
fn shell() -> PathBuf {
    fn on_path(name: &str) -> Option<PathBuf> {
        let paths = std::env::var_os("PATH")?;
        std::env::split_paths(&paths)
            .map(|dir| dir.join(name))
            .find(|candidate| candidate.is_file())
    }
    fn in_dir(dir: Option<std::ffi::OsString>, rest: &[&str]) -> Option<PathBuf> {
        let mut path = PathBuf::from(dir?);
        path.extend(rest);
        path.is_file().then_some(path)
    }
    on_path("pwsh.exe")
        .or_else(|| {
            in_dir(
                std::env::var_os("ProgramFiles"),
                &["PowerShell", "7", "pwsh.exe"],
            )
        })
        .or_else(|| {
            in_dir(
                std::env::var_os("SystemRoot"),
                &["System32", "WindowsPowerShell", "v1.0", "powershell.exe"],
            )
        })
        .unwrap_or_else(|| PathBuf::from("powershell.exe"))
}

/// Spawn the installer hidden, with its output appended to `update.log` — a
/// file, not a pipe: this process is gone by the time the installer finishes,
/// and a broken pipe under `ErrorActionPreference = Stop` could abort the
/// install. Returns the log and the child (the caller waits on it).
#[cfg(windows)]
fn spawn_installer(version: &str) -> Result<(PathBuf, std::process::Child), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let log = update_log_path();
    let spawn = (|| -> std::io::Result<std::process::Child> {
        if let Some(parent) = log.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut out = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log)?;
        use std::io::Write;
        writeln!(
            out,
            "=== Taskbud {CURRENT}: installing v{version} — {} ===",
            chrono::Utc::now().format("%Y-%m-%d %H:%M:%S UTC")
        )?;
        let err = out.try_clone()?;
        std::process::Command::new(shell())
            .args(installer_args())
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::from(out))
            .stderr(Stdio::from(err))
            .spawn()
    })();
    spawn
        .map(|child| (log, child))
        .map_err(|e| format!("cannot start the update installer: {e}"))
}

#[cfg(not(windows))]
fn spawn_installer(_version: &str) -> Result<(PathBuf, std::process::Child), String> {
    Err("in-place updates are installed by tools/install.ps1 on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installer_command_downloads_then_runs_the_official_installer_as_a_file() {
        let script = installer_script();
        // Runs as a file: `irm | iex` cannot carry a param() block on PS 5.1 —
        // and that 5.1 fallback needs -UseBasicParsing.
        assert!(script.starts_with("$ErrorActionPreference = 'Stop';"));
        assert!(script.contains(&format!("irm {INSTALLER_URL} -UseBasicParsing -OutFile $p")));
        assert!(script.contains("& $p"));
        assert!(script.contains("finally"));
        assert!(script.contains("Remove-Item -LiteralPath $p"));
        assert!(!script.contains("| iex"));
        assert_eq!(installer_script(), script, "deterministic");

        let args = installer_args();
        assert_eq!(
            &args[..5],
            [
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command"
            ]
        );
        assert_eq!(args[5], script);
        assert_eq!(args.len(), 6);
        assert!(INSTALLER_URL.ends_with("main/tools/install.ps1"));
        assert!(INSTALLER_URL.contains(update::REPO));
    }

    #[test]
    fn the_log_lives_next_to_the_exe() {
        let log = update_log_path();
        assert_eq!(log.file_name().and_then(|n| n.to_str()), Some("update.log"));
        assert!(log.components().any(|c| c.as_os_str() == INSTALL_DIR));
    }
}
