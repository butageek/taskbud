//! Minimal LLM client for the provider configured in settings. Non-streaming,
//! pure-Rust TLS, provider-agnostic: anything OpenAI-compatible (OpenAI, Ollama,
//! LM Studio, Groq, OpenRouter, DeepSeek, vLLM…) plus Anthropic's Messages API.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{CoreError, Result};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmConfig {
    /// `"openai"` for any OpenAI-compatible endpoint, `"anthropic"` for Anthropic.
    pub provider: String,
    /// Display name of the preset ("OpenAI", "Ollama", …).
    pub label: String,
    pub base_url: String,
    pub model: String,
}

impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            provider: "openai".into(),
            label: "OpenAI".into(),
            base_url: "https://api.openai.com/v1".into(),
            model: "gpt-4o-mini".into(),
        }
    }
}

impl LlmConfig {
    pub fn presets() -> Vec<LlmConfig> {
        vec![
            LlmConfig::default(),
            LlmConfig {
                provider: "anthropic".into(),
                label: "Anthropic".into(),
                base_url: "https://api.anthropic.com/v1".into(),
                model: "claude-sonnet-4-5".into(),
            },
            LlmConfig {
                provider: "openai".into(),
                label: "Ollama (local)".into(),
                base_url: "http://localhost:11434/v1".into(),
                model: "llama3.1".into(),
            },
            LlmConfig {
                provider: "openai".into(),
                label: "LM Studio (local)".into(),
                base_url: "http://localhost:1234/v1".into(),
                model: "".into(),
            },
        ]
    }

    pub fn normalize(&mut self) {
        self.base_url = self.base_url.trim().trim_end_matches('/').to_string();
        self.model = self.model.trim().to_string();
        self.label = self.label.trim().to_string();
        if self.provider.is_empty() {
            self.provider = "openai".into();
        }
    }

    pub fn is_local(&self) -> bool {
        // Parse the authority segment (`scheme://[user@]host[:port]/...`) rather than
        // doing a raw substring match so URLs like `https://evil.test/?localhost` don't
        // match and IPv6 loopback (`[::1]`) does.
        let rest = self
            .base_url
            .split_once("://")
            .map(|(_, r)| r)
            .unwrap_or(self.base_url.as_str());
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
        let host_port = authority.rsplit('@').next().unwrap_or("");
        let host = if let Some(inner) = host_port.strip_prefix('[') {
            inner.split(']').next().unwrap_or("")
        } else {
            host_port.split(':').next().unwrap_or("")
        };
        matches!(
            host.to_ascii_lowercase().as_str(),
            "localhost" | "127.0.0.1" | "0.0.0.0" | "::1"
        )
    }
}

pub struct LlmClient {
    agent: ureq::Agent,
    cfg: LlmConfig,
    api_key: String,
}

impl LlmClient {
    pub fn new(mut cfg: LlmConfig, api_key: impl Into<String>) -> Self {
        cfg.normalize();
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(120)))
            // Handle non-2xx ourselves so we can surface the provider's error body.
            .http_status_as_error(false)
            .build()
            .into();
        Self {
            agent,
            cfg,
            api_key: api_key.into().trim().to_string(),
        }
    }

    pub fn config(&self) -> &LlmConfig {
        &self.cfg
    }

    pub fn ping(&self) -> Result<String> {
        let out = self.complete_with_mode(
            "You are a connectivity check. Reply with exactly the word OK and nothing else.",
            "ping",
            false,
        )?;
        Ok(out.trim().chars().take(80).collect())
    }

    pub fn complete(&self, system: &str, user: &str) -> Result<String> {
        self.complete_with_mode(system, user, true)
    }

    /// Model ids the configured endpoint offers. OpenAI-compatible servers and
    /// Anthropic both expose `GET /models`; a local server needs no key.
    pub fn list_models(&self) -> Result<Vec<String>> {
        let (url, headers) = match self.cfg.provider.as_str() {
            "anthropic" => (
                format!("{}/models?limit=1000", self.cfg.base_url),
                vec![
                    ("x-api-key", self.api_key.clone()),
                    ("anthropic-version", "2023-06-01".to_string()),
                ],
            ),
            _ => {
                let mut headers: Vec<(&str, String)> = Vec::new();
                if !self.api_key.is_empty() {
                    headers.push(("Authorization", format!("Bearer {}", self.api_key)));
                }
                (format!("{}/models", self.cfg.base_url), headers)
            }
        };
        let resp = self.get(&url, &headers)?;
        let models = parse_models(&resp);
        if models.is_empty() {
            return Err(CoreError::Llm(format!(
                "{} listed no models — check the base URL and API key",
                self.cfg.base_url
            )));
        }
        Ok(models)
    }

    fn complete_with_mode(&self, system: &str, user: &str, json_mode: bool) -> Result<String> {
        match self.cfg.provider.as_str() {
            "anthropic" => self.anthropic(system, user),
            _ if !json_mode => self.openai_compatible(system, user, false),
            _ => match self.openai_compatible(system, user, true) {
                Err(CoreError::Llm(msg)) if msg.starts_with("HTTP 400") => {
                    log::info!("endpoint rejected JSON mode; retrying without response_format");
                    self.openai_compatible(system, user, false)
                }
                other => other,
            },
        }
    }

    fn openai_compatible(&self, system: &str, user: &str, json_mode: bool) -> Result<String> {
        let url = format!("{}/chat/completions", self.cfg.base_url);
        let mut body = json!({
            "model": self.cfg.model,
            "temperature": 0.3,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": user }
            ]
        });
        if json_mode {
            body["response_format"] = json!({ "type": "json_object" });
        }
        let mut headers: Vec<(&str, String)> = vec![("Content-Type", "application/json".into())];
        if !self.api_key.is_empty() {
            headers.push(("Authorization", format!("Bearer {}", self.api_key)));
        }
        let resp = self.send(&url, &headers, &body)?;
        let text = resp
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                CoreError::Llm(format!(
                    "unexpected response shape: {}",
                    truncate(&resp.to_string(), 300)
                ))
            })?;
        Ok(text.to_string())
    }

    fn anthropic(&self, system: &str, user: &str) -> Result<String> {
        let url = format!("{}/messages", self.cfg.base_url);
        let body = json!({
            "model": self.cfg.model,
            "max_tokens": 1500,
            "temperature": 0.3,
            "system": system,
            "messages": [ { "role": "user", "content": user } ]
        });
        let headers: Vec<(&str, String)> = vec![
            ("Content-Type", "application/json".into()),
            ("x-api-key", self.api_key.clone()),
            ("anthropic-version", "2023-06-01".into()),
        ];
        let resp = self.send(&url, &headers, &body)?;
        let text = resp
            .pointer("/content/0/text")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                CoreError::Llm(format!(
                    "unexpected response shape: {}",
                    truncate(&resp.to_string(), 300)
                ))
            })?;
        Ok(text.to_string())
    }

    fn get(&self, url: &str, headers: &[(&str, String)]) -> Result<Value> {
        let mut req = self.agent.get(url);
        for (k, v) in headers {
            req = req.header(*k, v.as_str());
        }
        let resp = req.call().map_err(|e| CoreError::Llm(self.describe(e)))?;
        self.finish(resp)
    }

    fn send(&self, url: &str, headers: &[(&str, String)], body: &Value) -> Result<Value> {
        let mut req = self.agent.post(url);
        for (k, v) in headers {
            req = req.header(*k, v.as_str());
        }
        let resp = req
            .send_json(body)
            .map_err(|e| CoreError::Llm(self.describe(e)))?;
        self.finish(resp)
    }

    /// Shared status handling for `get`/`send`, so provider errors surface with
    /// the same hints and body excerpt everywhere.
    fn finish(&self, resp: ureq::http::Response<ureq::Body>) -> Result<Value> {
        let status = resp.status();
        if !status.is_success() {
            let detail = resp.into_body().read_to_string().unwrap_or_default();
            let hint = match status.as_u16() {
                401 | 403 => " (check the API key)",
                404 => " (check the base URL and model name)",
                429 => " (rate limited; try again shortly)",
                _ => "",
            };
            return Err(CoreError::Llm(format!(
                "HTTP {}{}: {}",
                status.as_u16(),
                hint,
                truncate(detail.trim(), 500)
            )));
        }
        resp.into_body().read_json::<Value>().map_err(|e| {
            CoreError::Llm(format!("invalid JSON from provider: {}", self.describe(e)))
        })
    }

    fn describe(&self, e: ureq::Error) -> String {
        let msg = e.to_string();
        if self.cfg.is_local() {
            format!(
                "{msg}. Is the local server running at {}? (e.g. `ollama serve` or LM Studio's local server)",
                self.cfg.base_url
            )
        } else {
            msg
        }
    }
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        let t: String = s.chars().take(n).collect();
        format!("{t}…")
    }
}

/// Model ids from a `/models` response. OpenAI and Anthropic use
/// `{ "data": [{ "id": … }] }`; some gateways answer with a bare array or
/// `name` instead of `id`, so accept those too. Sorted and de-duplicated for a
/// stable picker.
pub fn parse_models(v: &Value) -> Vec<String> {
    let items = v
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let mut models: Vec<String> = items
        .into_iter()
        .flatten()
        .filter_map(|m| {
            m.get("id")
                .or_else(|| m.get("name"))
                .and_then(Value::as_str)
                .or_else(|| m.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .collect();
    models.sort_by_key(|m| m.to_ascii_lowercase());
    models.dedup();
    models
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_model_lists_leniently() {
        let data = json!({"data": [{"id": "b"}, {"id": "a"}, {"id": "a"}, {"display_name": "x"}]});
        assert_eq!(parse_models(&data), vec!["a", "b"]);
        let bare = json!(["qwen:7b", "llama3:latest"]);
        assert_eq!(parse_models(&bare), vec!["llama3:latest", "qwen:7b"]);
        let names = json!({"data": [{"name": "m2"}, {"id": "m1"}]});
        assert_eq!(parse_models(&names), vec!["m1", "m2"]);
        assert!(parse_models(&json!({"data": []})).is_empty());
        assert!(parse_models(&json!({"error": "nope"})).is_empty());
    }

    #[test]
    fn presets_are_sane() {
        let p = LlmConfig::presets();
        assert!(p.iter().any(|c| c.is_local()));
        let mut c = LlmConfig {
            base_url: "http://localhost:1234/v1/".into(),
            ..LlmConfig::default()
        };
        c.normalize();
        assert_eq!(c.base_url, "http://localhost:1234/v1");
    }

    #[test]
    fn is_local_parses_host_only() {
        let cfg = |url: &str| LlmConfig {
            base_url: url.into(),
            ..LlmConfig::default()
        };
        assert!(cfg("http://localhost:11434/v1").is_local());
        assert!(cfg("http://127.0.0.1:8080/v1").is_local());
        assert!(cfg("http://[::1]:11434/v1").is_local());
        assert!(!cfg("https://api.openai.com/v1").is_local());
        assert!(!cfg("https://evil.example/v1?host=localhost").is_local());
    }
}
