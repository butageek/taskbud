//! API keys live in the OS credential store (Windows Credential Manager,
//! macOS Keychain, Linux keyutils/secret-service via the `keyring` crate) — never
//! in settings files or the webview. Environment variables are a fallback for
//! headless setups: `QUICKTREE_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`.

use keyring::{Entry, Error as KeyringError};

use crate::error::{CoreError, Result};

const SERVICE: &str = "QuickTree";

fn entry(provider: &str) -> Result<Entry> {
    Entry::new(SERVICE, &format!("quicktree:{provider}:api-key"))
        .map_err(|e| CoreError::Keyring(e.to_string()))
}

pub fn set_api_key(provider: &str, key: &str) -> Result<()> {
    let key = key.trim();
    if key.is_empty() {
        return delete_api_key(provider);
    }
    entry(provider)?
        .set_password(key)
        .map_err(|e| CoreError::Keyring(format!("could not save API key: {e}")))
}

pub fn delete_api_key(provider: &str) -> Result<()> {
    match entry(provider)?.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(e) => Err(CoreError::Keyring(format!("could not delete API key: {e}"))),
    }
}

/// Where the key would come from: `keychain`, `env`, or `none`.
pub fn api_key_source(provider: &str) -> Result<&'static str> {
    match entry(provider)?.get_password() {
        Ok(_) => return Ok("keychain"),
        Err(KeyringError::NoEntry) => {}
        Err(e) => log::warn!("credential store unavailable: {e}"),
    }
    Ok(if env_key(provider).is_some() {
        "env"
    } else {
        "none"
    })
}

/// Keychain first, then environment variables.
pub fn get_api_key(provider: &str) -> Result<Option<String>> {
    match entry(provider)?.get_password() {
        Ok(k) => return Ok(Some(k)),
        Err(KeyringError::NoEntry) => {}
        Err(e) => log::warn!("credential store unavailable: {e}"),
    }
    Ok(env_key(provider))
}

fn env_key(provider: &str) -> Option<String> {
    let env = match provider {
        "anthropic" => ["QUICKTREE_API_KEY", "ANTHROPIC_API_KEY"]
            .iter()
            .find_map(|k| std::env::var(k).ok()),
        "openai" => ["QUICKTREE_API_KEY", "OPENAI_API_KEY"]
            .iter()
            .find_map(|k| std::env::var(k).ok()),
        _ => std::env::var("QUICKTREE_API_KEY").ok(),
    };
    env.map(|k| k.trim().to_string()).filter(|k| !k.is_empty())
}
