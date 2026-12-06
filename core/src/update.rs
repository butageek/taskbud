//! In-app update checks: is there a newer GitHub release than the running build?
//!
//! Taskbud ships as a zip on GitHub Releases, so "is there an update" is one
//! `releases/latest` lookup compared with [`CURRENT`]. The shell
//! (`src-tauri/src/update.rs`) owns the threads, the events and the installer;
//! everything here is pure and unit-tested, and the only network call is a
//! plain GET that runs on the caller's thread (never the UI thread).

use std::time::Duration;

use serde::Serialize;

use crate::error::{CoreError, Result};

/// `owner/repo` the release feed and the installer come from.
pub const REPO: &str = "butageek/taskbud";
/// The running version (`[workspace.package] version`).
pub const CURRENT: &str = env!("CARGO_PKG_VERSION");
/// Where the installer puts the app; `update.log` lives here too.
pub const INSTALL_DIR: &str = "Taskbud";
const LATEST_URL: &str = "https://api.github.com/repos/butageek/taskbud/releases/latest";

/// Asks GitHub for the newest published release tag (`v0.3.0`). Blocking;
/// callers run it off the UI thread. A failure is a message, never a panic.
pub fn latest_release_tag() -> Result<String> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(10)))
        .build()
        .into();
    let body = agent
        .get(LATEST_URL)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", concat!("taskbud/", env!("CARGO_PKG_VERSION")))
        .call()
        .map_err(|e| CoreError::Update(format!("cannot reach GitHub: {e}")))?
        .into_body()
        .read_to_string()
        .map_err(|e| CoreError::Update(format!("unreadable release document: {e}")))?;
    latest_tag(&body)
}

/// `tag_name` of a `releases/latest` document: `v0.1.1`.
pub fn latest_tag(body: &str) -> Result<String> {
    let value: serde_json::Value = serde_json::from_str(body)
        .map_err(|e| CoreError::Update(format!("unexpected release document: {e}")))?;
    value
        .get("tag_name")
        .and_then(|t| t.as_str())
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .ok_or_else(|| CoreError::Update("no tag_name in the release document".into()))
}

/// Where the updater stands. One check and one install at a time; every
/// terminal state can be retried.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum UpdateState {
    /// No check has run yet.
    #[default]
    Unknown,
    Checking,
    /// The newest release is the running version (or an older dev build).
    UpToDate,
    /// A newer release exists: its version, `v` stripped.
    Available(String),
    /// The check failed: why (offline, rate-limited, a tag that is not a version).
    Failed(String),
    /// The installer is running; this process expects to be stopped by it.
    Installing(String),
    /// The installer exited while this process is still alive: it gave up
    /// before the replace step (download failed, …). See `update.log`.
    InstallFailed(String),
}

impl UpdateState {
    /// The version waiting to be installed or being installed, if any.
    fn pending(&self) -> Option<&str> {
        match self {
            UpdateState::Available(v)
            | UpdateState::Installing(v)
            | UpdateState::InstallFailed(v) => Some(v),
            _ => None,
        }
    }

    /// The `state` discriminator the UI switches on.
    pub fn key(&self) -> &'static str {
        match self {
            UpdateState::Unknown => "unknown",
            UpdateState::Checking => "checking",
            UpdateState::UpToDate => "up_to_date",
            UpdateState::Available(_) => "available",
            UpdateState::Failed(_) => "failed",
            UpdateState::Installing(_) => "installing",
            UpdateState::InstallFailed(_) => "install_failed",
        }
    }
}

/// What a release tag means for the running version.
pub fn classify(latest_tag: &str, current: &str) -> UpdateState {
    let latest = strip_v(latest_tag).to_string();
    match parse_version(&latest) {
        Some(_) if is_newer(&latest, current) => UpdateState::Available(latest),
        Some(_) => UpdateState::UpToDate,
        None => UpdateState::Failed(format!("tag {latest_tag:?} is not a version")),
    }
}

pub fn strip_v(version: &str) -> &str {
    version.trim().trim_start_matches(['v', 'V'])
}

/// `1.2.3` → `(1, 2, 3)`. Exactly three numeric parts; garbage, a missing
/// part or a prerelease suffix is `None`, so a bad tag is never installed.
pub fn parse_version(version: &str) -> Option<(u64, u64, u64)> {
    let numbers: Vec<&str> = version.trim().split('.').collect();
    if numbers.len() != 3 {
        return None;
    }
    Some((
        numbers[0].parse().ok()?,
        numbers[1].parse().ok()?,
        numbers[2].parse().ok()?,
    ))
}

/// Numeric `major.minor.patch` comparison; a `v` prefix on either side is
/// ignored and anything unparseable is "not newer".
pub fn is_newer(latest: &str, current: &str) -> bool {
    match (
        parse_version(strip_v(latest)),
        parse_version(strip_v(current)),
    ) {
        (Some(latest), Some(current)) => latest > current,
        _ => false,
    }
}

/// The one-line status under the version, when there is something to say.
pub fn status_line(state: &UpdateState) -> Option<String> {
    Some(match state {
        UpdateState::Unknown => return None,
        UpdateState::Checking => "Checking for updates…".into(),
        UpdateState::UpToDate => format!("Up to date (v{CURRENT})"),
        UpdateState::Available(v) => format!("v{v} available (running v{CURRENT})"),
        UpdateState::Failed(why) => format!("Update check failed: {why}"),
        UpdateState::Installing(v) => format!("Installing v{v} — Taskbud restarts when it is done"),
        UpdateState::InstallFailed(_) => {
            format!("Update did not complete — see update.log in %LOCALAPPDATA%\\{INSTALL_DIR}")
        }
    })
}

/// The label of the install button (`None`: nothing to install) and whether
/// it can be clicked.
pub fn install_action(state: &UpdateState) -> Option<InstallAction> {
    let version = state.pending()?;
    Some(match state {
        UpdateState::Installing(_) => InstallAction {
            label: format!("Installing v{version}…"),
            enabled: false,
        },
        _ => InstallAction {
            label: format!("Install update v{version}"),
            enabled: true,
        },
    })
}

/// What the settings dialog shows about updates — [`UpdateState`] flattened
/// for TypeScript.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateView {
    /// `unknown`, `checking`, `up_to_date`, `available`, `failed`, `installing`,
    /// `install_failed`.
    pub state: &'static str,
    /// The version one can install (or tried to), `v` stripped.
    pub version: Option<String>,
    pub current: &'static str,
    pub status: Option<String>,
    /// Install button label and whether it can be clicked.
    pub install: Option<InstallAction>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct InstallAction {
    pub label: String,
    pub enabled: bool,
}

pub fn view(state: &UpdateState) -> UpdateView {
    UpdateView {
        state: state.key(),
        version: state.pending().map(str::to_string),
        current: CURRENT,
        status: status_line(state),
        install: install_action(state),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newer_versions_are_detected_numerically() {
        assert!(is_newer("v0.5.0", "0.4.9"));
        assert!(is_newer("0.4.2", "v0.4.1"));
        assert!(is_newer("1.0.0", "0.9.9"));
        assert!(is_newer("0.10.0", "v0.9.0"), "numeric, not lexicographic");
        assert!(is_newer("0.2.10", "0.2.9"));
    }

    #[test]
    fn same_older_and_unparseable_are_not_newer() {
        assert!(!is_newer("v0.4.0", "0.4.0"));
        assert!(!is_newer("v0.3.9", "0.4.0"));
        assert!(!is_newer("garbage", "0.4.0"));
        assert!(!is_newer("v0.5.0-beta", "0.4.0"), "a prerelease never nags");
        assert!(!is_newer("", "0.4.0"));
        assert!(!is_newer("0.5", "0.4.9"), "a missing part is not a version");
        assert!(!is_newer("0.5.0", "0.4"));
        assert!(!is_newer("0.5.0.1", "0.4.0"));
        assert!(!is_newer("-1.0.0", "0.4.0"));
    }

    #[test]
    fn parses_and_strips_versions() {
        assert_eq!(strip_v("v0.3.0"), "0.3.0");
        assert_eq!(strip_v(" V1.2.3 "), "1.2.3");
        assert_eq!(strip_v("0.3.0"), "0.3.0");
        assert_eq!(parse_version("1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_version("v1.2.3"), None, "strip_v runs first");
        assert_eq!(parse_version("1.2"), None);
        assert_eq!(parse_version("1.2.3.4"), None);
        assert_eq!(parse_version("a.b.c"), None);
        assert_eq!(parse_version("1.2.3-rc1"), None);
    }

    #[test]
    fn reads_the_tag_name_leniently_but_not_from_garbage() {
        assert_eq!(
            latest_tag(r#"{"tag_name":"v0.1.1","name":"…","assets":[]}"#).unwrap(),
            "v0.1.1"
        );
        assert_eq!(latest_tag(r#"{"tag_name": " v0.2.0 "}"#).unwrap(), "v0.2.0");
        assert!(latest_tag(r#"{"tag_name":"  "}"#).is_err(), "blank tag");
        assert!(latest_tag(r#"{"message":"rate limit"}"#).is_err(), "no tag");
        assert!(latest_tag("<html>404</html>").is_err(), "not JSON");
        assert!(latest_tag("").is_err());
    }

    #[test]
    fn classifies_a_tag_against_the_running_version() {
        assert_eq!(
            classify("v0.1.1", "0.1.0"),
            UpdateState::Available("0.1.1".into())
        );
        assert_eq!(classify("0.1.0", "0.1.0"), UpdateState::UpToDate);
        assert_eq!(
            classify("v0.0.9", "0.1.0"),
            UpdateState::UpToDate,
            "older than a dev build"
        );
        assert_eq!(
            classify("nightly", "0.1.0"),
            UpdateState::Failed(r#"tag "nightly" is not a version"#.into())
        );
        assert_eq!(
            classify("v0.2.0-rc1", "0.1.0"),
            UpdateState::Failed(r#"tag "v0.2.0-rc1" is not a version"#.into())
        );
        assert!(parse_version(CURRENT).is_some(), "{CURRENT}");
    }

    #[test]
    fn install_button_follows_the_state() {
        for state in [
            UpdateState::Unknown,
            UpdateState::Checking,
            UpdateState::UpToDate,
            UpdateState::Failed("x".into()),
        ] {
            assert_eq!(install_action(&state), None);
        }
        assert_eq!(
            install_action(&UpdateState::Available("0.1.1".into())),
            Some(InstallAction {
                label: "Install update v0.1.1".into(),
                enabled: true
            })
        );
        assert_eq!(
            install_action(&UpdateState::Installing("0.1.1".into())),
            Some(InstallAction {
                label: "Installing v0.1.1…".into(),
                enabled: false
            })
        );
        assert_eq!(
            install_action(&UpdateState::InstallFailed("0.1.1".into())),
            Some(InstallAction {
                label: "Install update v0.1.1".into(),
                enabled: true
            }),
            "a failed install can be retried"
        );
    }

    #[test]
    fn status_lines_explain_every_state() {
        assert_eq!(status_line(&UpdateState::Unknown), None);
        assert_eq!(
            status_line(&UpdateState::Checking).as_deref(),
            Some("Checking for updates…")
        );
        assert_eq!(
            status_line(&UpdateState::UpToDate),
            Some(format!("Up to date (v{CURRENT})"))
        );
        assert_eq!(
            status_line(&UpdateState::Available("0.9.0".into())),
            Some(format!("v0.9.0 available (running v{CURRENT})"))
        );
        assert_eq!(
            status_line(&UpdateState::Failed("rate limited".into())).as_deref(),
            Some("Update check failed: rate limited")
        );
        let installing = status_line(&UpdateState::Installing("0.9.0".into())).unwrap();
        assert!(installing.contains("restarts"), "{installing}");
        let failed = status_line(&UpdateState::InstallFailed("0.9.0".into())).unwrap();
        assert!(
            failed.contains("update.log") && failed.contains(INSTALL_DIR),
            "{failed}"
        );
    }

    #[test]
    fn the_view_mirrors_the_state_and_serializes_camel_case() {
        let available = super::view(&UpdateState::Available("0.9.0".into()));
        assert_eq!(available.state, "available");
        assert_eq!(available.version.as_deref(), Some("0.9.0"));
        assert_eq!(available.current, CURRENT);
        let json = serde_json::to_string(&available).unwrap();
        assert!(
            json.contains("\"state\":\"available\"")
                && json.contains("\"version\":\"0.9.0\"")
                && json.contains("\"install\":{")
                && json.contains("\"enabled\":true"),
            "{json}"
        );

        assert_eq!(view(&UpdateState::Unknown).state, "unknown");
        assert_eq!(view(&UpdateState::Checking).state, "checking");
        assert_eq!(view(&UpdateState::UpToDate).state, "up_to_date");
        assert_eq!(view(&UpdateState::Failed("x".into())).state, "failed");
        assert_eq!(
            view(&UpdateState::Installing("0.9.0".into())).state,
            "installing"
        );
        assert_eq!(
            view(&UpdateState::InstallFailed("0.9.0".into())).state,
            "install_failed"
        );
        assert_eq!(view(&UpdateState::Unknown).install, None);
    }
}
