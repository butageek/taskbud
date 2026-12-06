//! Minimal LLM client used for "smart breakdown". Non-streaming, pure-Rust TLS,
//! provider-agnostic: anything OpenAI-compatible (OpenAI, Ollama, LM Studio, Groq,
//! OpenRouter, DeepSeek, vLLM…) plus Anthropic's Messages API.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    error::{CoreError, Result},
    models::{AiBreakdown, AiSubtask},
};

pub const SYSTEM_BREAKDOWN: &str = "You are Taskbud's planning assistant. The user gives you a task or a rough note. \
Produce a concise breakdown: a short main-task title (max 80 characters) and 3-8 concrete, actionable subtasks in logical order. \
Each subtask has an imperative title (max 100 characters), optional one-sentence notes, and an optional estimate_minutes (integer). \
Prefer outcomes over vague steps, never repeat the main task as a subtask, and never add commentary. \
Respond with ONLY a JSON object of this exact shape: \
{\"title\": string, \"subtasks\": [{\"title\": string, \"notes\": string, \"estimate_minutes\": number|null}]}";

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

    pub fn breakdown(&self, text: &str, context: Option<&str>) -> Result<AiBreakdown> {
        let mut user = format!("Task to break down:\n{}", text.trim());
        if let Some(ctx) = context.map(str::trim).filter(|c| !c.is_empty()) {
            user.push_str("\n\nExisting tasks in the same list (avoid duplicating these):\n");
            user.push_str(ctx);
        }
        let raw = self.complete_with_mode(SYSTEM_BREAKDOWN, &user, true)?;
        parse_breakdown(&raw, text)
    }

    pub fn complete(&self, system: &str, user: &str) -> Result<String> {
        self.complete_with_mode(system, user, true)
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

    fn send(&self, url: &str, headers: &[(&str, String)], body: &Value) -> Result<Value> {
        let mut req = self.agent.post(url);
        for (k, v) in headers {
            req = req.header(*k, v.as_str());
        }
        let resp = req
            .send_json(body)
            .map_err(|e| CoreError::Llm(self.describe(e)))?;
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

/// Tolerant parser for model output: strips code fences, picks the outermost JSON
/// object, accepts `subtasks`/`tasks`/`items`, string items, and a few aliases.
pub fn parse_breakdown(raw: &str, fallback_title: &str) -> Result<AiBreakdown> {
    let s = raw.trim();
    let s = s
        .strip_prefix("```json")
        .or_else(|| s.strip_prefix("```"))
        .unwrap_or(s);
    let s = s.trim().trim_end_matches("```").trim();
    let (start, end) = match (s.find('{'), s.rfind('}')) {
        (Some(a), Some(b)) if a < b => (a, b + 1),
        _ => {
            return Err(CoreError::Llm(format!(
                "model did not return JSON: {}",
                truncate(s, 200)
            )))
        }
    };
    let v: Value = serde_json::from_str(&s[start..end]).map_err(|e| {
        CoreError::Llm(format!(
            "model returned invalid JSON ({e}): {}",
            truncate(&s[start..end], 200)
        ))
    })?;

    let fallback: String = fallback_title.trim().chars().take(200).collect();
    let title = ["title", "mainTask", "main_task", "task", "name"]
        .iter()
        .filter_map(|k| v.get(k).and_then(Value::as_str))
        .map(str::trim)
        .find(|t| !t.is_empty())
        .map(|t| t.chars().take(200).collect::<String>())
        .unwrap_or(fallback);

    let items = ["subtasks", "sub_tasks", "tasks", "items", "steps"]
        .iter()
        .find_map(|k| v.get(k).and_then(Value::as_array))
        .cloned()
        .unwrap_or_default();

    let subtasks = items
        .iter()
        .filter_map(parse_subtask)
        .take(12)
        .collect::<Vec<_>>();
    if subtasks.is_empty() {
        return Err(CoreError::Llm("model returned no subtasks".into()));
    }
    Ok(AiBreakdown { title, subtasks })
}

fn parse_subtask(item: &Value) -> Option<AiSubtask> {
    if let Some(s) = item.as_str() {
        let t = s.trim();
        return (!t.is_empty()).then(|| AiSubtask {
            title: t.chars().take(200).collect(),
            notes: String::new(),
            estimate_minutes: None,
        });
    }
    let title = ["title", "task", "name", "summary"]
        .iter()
        .filter_map(|k| item.get(k).and_then(Value::as_str))
        .map(str::trim)
        .find(|t| !t.is_empty())?;
    let notes = ["notes", "description", "detail", "details"]
        .iter()
        .filter_map(|k| item.get(k).and_then(Value::as_str))
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    let estimate_minutes = ["estimate_minutes", "estimateMinutes", "estimate", "minutes"]
        .iter()
        .find_map(|k| item.get(k))
        .and_then(parse_minutes);
    Some(AiSubtask {
        title: title.chars().take(200).collect(),
        notes,
        estimate_minutes,
    })
}

fn parse_minutes(v: &Value) -> Option<i64> {
    const MAX_MIN: i64 = 60 * 24;
    if let Some(n) = v.as_i64() {
        return (n > 0).then_some(n.min(MAX_MIN));
    }
    if let Some(n) = v.as_f64() {
        if n.is_finite() && n > 0.0 {
            let rounded = n.round() as i64;
            return (rounded > 0).then_some(rounded.min(MAX_MIN));
        }
        return None;
    }
    if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        let num_str: String = trimmed
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect();
        if let Ok(n) = num_str.parse::<f64>() {
            if n.is_finite() && n > 0.0 {
                let lower = trimmed.to_ascii_lowercase();
                let mult = if lower.contains('h') { 60.0 } else { 1.0 };
                let mins = (n * mult).round();
                if mins >= 1.0 {
                    return Some((mins.min(MAX_MIN as f64)) as i64);
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_json() {
        let b = parse_breakdown(
            r#"{"title":"Launch blog","subtasks":[{"title":"Pick topic","notes":"Audience first","estimate_minutes":30},{"title":"Draft"}]}"#,
            "x",
        )
        .unwrap();
        assert_eq!(b.title, "Launch blog");
        assert_eq!(b.subtasks.len(), 2);
        assert_eq!(b.subtasks[0].estimate_minutes, Some(30));
        assert_eq!(b.subtasks[1].notes, "");
    }

    #[test]
    fn parses_fenced_and_lenient_shapes() {
        let b = parse_breakdown(
            "```json\n{\"main_task\": \"x\", \"tasks\": [\"Do A\", {\"title\": \"Do B\", \"estimate\": \"2h\"}]}\n```",
            "fallback",
        )
        .unwrap();
        assert_eq!(b.title, "x");
        assert_eq!(b.subtasks[0].title, "Do A");
        assert_eq!(b.subtasks[1].estimate_minutes, Some(120));
    }

    #[test]
    fn rejects_garbage() {
        assert!(parse_breakdown("no json here", "t").is_err());
        assert!(parse_breakdown("{\"title\": \"x\", \"subtasks\": []}", "t").is_err());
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

    #[test]
    fn parse_minutes_handles_fractions_and_overflow() {
        assert_eq!(parse_minutes(&json!("1.5h")), Some(90));
        assert_eq!(parse_minutes(&json!(0.4)), None);
        assert_eq!(parse_minutes(&json!("999999999999999999h")), Some(60 * 24));
    }
}
