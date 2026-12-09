// Package llm is a minimal LLM client for the provider configured in
// settings: non-streaming, provider-agnostic, anything OpenAI-compatible
// (OpenAI, Ollama, LM Studio, Groq, OpenRouter, DeepSeek, vLLM…) plus
// Anthropic's Messages API. It is a 1:1 port of the former Rust
// `core/src/llm.rs`.
package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// Error is a failed request or an answer the provider's API does not shape as
// expected (the Rust `CoreError::Llm`): its text is what the settings dialog
// shows.
type Error string

func (e Error) Error() string { return string(e) }

// DefaultTransport serves the clients New makes: nil is Go's default, which
// takes proxies from the environment. The app swaps in mygo's, which follows
// the system's proxy settings as the webview does.
var DefaultTransport http.RoundTripper

// Config describes a provider endpoint.
type Config struct {
	// Provider is "openai" for any OpenAI-compatible endpoint, "anthropic"
	// for Anthropic.
	Provider string `json:"provider"`
	// Label is the display name of the preset ("OpenAI", "Ollama", …).
	Label   string `json:"label"`
	BaseURL string `json:"baseUrl"`
	Model   string `json:"model"`
}

// DefaultConfig is the OpenAI preset.
func DefaultConfig() Config {
	return Config{Provider: "openai", Label: "OpenAI", BaseURL: "https://api.openai.com/v1", Model: "gpt-4o-mini"}
}

// Presets lists the providers the settings dialog offers.
func Presets() []Config {
	return []Config{
		DefaultConfig(),
		{Provider: "anthropic", Label: "Anthropic", BaseURL: "https://api.anthropic.com/v1", Model: "claude-sonnet-4-5"},
		{Provider: "openai", Label: "Ollama (local)", BaseURL: "http://localhost:11434/v1", Model: "llama3.1"},
		{Provider: "openai", Label: "LM Studio (local)", BaseURL: "http://localhost:1234/v1", Model: ""},
	}
}

// Normalize trims what the user typed and gives a missing provider its default.
func (c *Config) Normalize() {
	c.BaseURL = strings.TrimRight(strings.TrimSpace(c.BaseURL), "/")
	c.Model = strings.TrimSpace(c.Model)
	c.Label = strings.TrimSpace(c.Label)
	if c.Provider == "" {
		c.Provider = "openai"
	}
}

// IsLocal reports whether the endpoint is on this machine, and so needs no
// API key and a different hint when it does not answer.
func (c Config) IsLocal() bool {
	// Parse the authority segment (`scheme://[user@]host[:port]/...`) rather
	// than doing a raw substring match so URLs like
	// `https://evil.test/?localhost` don't match and IPv6 loopback (`[::1]`)
	// does.
	rest := c.BaseURL
	if _, after, found := strings.Cut(rest, "://"); found {
		rest = after
	}
	authority := rest
	if i := strings.IndexAny(authority, "/?#"); i >= 0 {
		authority = authority[:i]
	}
	hostPort := authority
	if at := strings.LastIndex(hostPort, "@"); at >= 0 {
		hostPort = hostPort[at+1:]
	}
	var host string
	if strings.HasPrefix(hostPort, "[") {
		host, _, _ = strings.Cut(strings.TrimPrefix(hostPort, "["), "]")
	} else {
		host, _, _ = strings.Cut(hostPort, ":")
	}
	switch strings.ToLower(host) {
	case "localhost", "127.0.0.1", "0.0.0.0", "::1":
		return true
	}
	return false
}

// Client talks to one provider with one key.
type Client struct {
	http   *http.Client
	cfg    Config
	apiKey string
}

// The whole request, connect to answer, has this long: a local model on a
// slow machine can take a while to warm up.
const timeout = 120 * time.Second

// New makes a client for cfg with apiKey (blank for a local server).
func New(cfg Config, apiKey string) *Client {
	cfg.Normalize()
	transport := DefaultTransport
	if transport == nil {
		transport = http.DefaultTransport
	}
	return &Client{
		http:   &http.Client{Timeout: timeout, Transport: transport},
		cfg:    cfg,
		apiKey: strings.TrimSpace(apiKey),
	}
}

// Config is the normalized configuration the client was made with.
func (c *Client) Config() Config { return c.cfg }

// Ping is the connectivity check: a one-word completion, answered with (at
// most) the first 80 characters the model said.
func (c *Client) Ping(ctx context.Context) (string, error) {
	out, err := c.completeWithMode(ctx,
		"You are a connectivity check. Reply with exactly the word OK and nothing else.", "ping", false)
	if err != nil {
		return "", err
	}
	return truncate(strings.TrimSpace(out), 80), nil
}

// Complete answers a system and a user prompt.
func (c *Client) Complete(ctx context.Context, system, user string) (string, error) {
	return c.completeWithMode(ctx, system, user, true)
}

// ListModels returns the model ids the configured endpoint offers.
// OpenAI-compatible servers and Anthropic both expose `GET /models`; a local
// server needs no key.
func (c *Client) ListModels(ctx context.Context) ([]string, error) {
	var url string
	var headers [][2]string
	if c.cfg.Provider == "anthropic" {
		url = c.cfg.BaseURL + "/models?limit=1000"
		headers = [][2]string{{"x-api-key", c.apiKey}, {"anthropic-version", "2023-06-01"}}
	} else {
		url = c.cfg.BaseURL + "/models"
		if c.apiKey != "" {
			headers = [][2]string{{"Authorization", "Bearer " + c.apiKey}}
		}
	}
	resp, err := c.get(ctx, url, headers)
	if err != nil {
		return nil, err
	}
	models := ParseModels(resp)
	if len(models) == 0 {
		return nil, Error(fmt.Sprintf("%s listed no models — check the base URL and API key", c.cfg.BaseURL))
	}
	return models, nil
}

func (c *Client) completeWithMode(ctx context.Context, system, user string, jsonMode bool) (string, error) {
	if c.cfg.Provider == "anthropic" {
		return c.anthropic(ctx, system, user)
	}
	if !jsonMode {
		return c.openAICompatible(ctx, system, user, false)
	}
	out, err := c.openAICompatible(ctx, system, user, true)
	var llmErr Error
	if errors.As(err, &llmErr) && strings.HasPrefix(string(llmErr), "HTTP 400") {
		// The endpoint rejected JSON mode: ask again without response_format.
		return c.openAICompatible(ctx, system, user, false)
	}
	return out, err
}

func (c *Client) openAICompatible(ctx context.Context, system, user string, jsonMode bool) (string, error) {
	body := map[string]any{
		"model":       c.cfg.Model,
		"temperature": 0.3,
		"messages": []map[string]string{
			{"role": "system", "content": system},
			{"role": "user", "content": user},
		},
	}
	if jsonMode {
		body["response_format"] = map[string]any{"type": "json_object"}
	}
	var headers [][2]string
	if c.apiKey != "" {
		headers = append(headers, [2]string{"Authorization", "Bearer " + c.apiKey})
	}
	resp, err := c.post(ctx, c.cfg.BaseURL+"/chat/completions", headers, body)
	if err != nil {
		return "", err
	}
	text, _ := pointer(resp, "choices", 0, "message", "content").(string)
	if text == "" {
		return "", Error("unexpected response shape: " + truncate(compact(resp), 300))
	}
	return text, nil
}

func (c *Client) anthropic(ctx context.Context, system, user string) (string, error) {
	body := map[string]any{
		"model":       c.cfg.Model,
		"max_tokens":  1500,
		"temperature": 0.3,
		"system":      system,
		"messages":    []map[string]string{{"role": "user", "content": user}},
	}
	headers := [][2]string{{"x-api-key", c.apiKey}, {"anthropic-version", "2023-06-01"}}
	resp, err := c.post(ctx, c.cfg.BaseURL+"/messages", headers, body)
	if err != nil {
		return "", err
	}
	text, _ := pointer(resp, "content", 0, "text").(string)
	if text == "" {
		return "", Error("unexpected response shape: " + truncate(compact(resp), 300))
	}
	return text, nil
}

func (c *Client) get(ctx context.Context, url string, headers [][2]string) (any, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, Error(c.describe(err))
	}
	return c.send(req, headers)
}

func (c *Client) post(ctx context.Context, url string, headers [][2]string, body any) (any, error) {
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, Error(c.describe(err))
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(encoded))
	if err != nil {
		return nil, Error(c.describe(err))
	}
	req.Header.Set("Content-Type", "application/json")
	return c.send(req, headers)
}

func (c *Client) send(req *http.Request, headers [][2]string) (any, error) {
	for _, h := range headers {
		req.Header.Set(h[0], h[1])
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, Error(c.describe(err))
	}
	return c.finish(resp)
}

// finish is the status handling every request shares, so provider errors
// surface with the same hints and body excerpt everywhere.
func (c *Client) finish(resp *http.Response) (any, error) {
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		hint := ""
		switch resp.StatusCode {
		case http.StatusUnauthorized, http.StatusForbidden:
			hint = " (check the API key)"
		case http.StatusNotFound:
			hint = " (check the base URL and model name)"
		case http.StatusTooManyRequests:
			hint = " (rate limited; try again shortly)"
		}
		return nil, Error(fmt.Sprintf("HTTP %d%s: %s", resp.StatusCode, hint, truncate(strings.TrimSpace(string(body)), 500)))
	}
	var value any
	if err := json.Unmarshal(body, &value); err != nil {
		return nil, Error(fmt.Sprintf("invalid JSON from provider: %s", c.describe(err)))
	}
	return value, nil
}

// describe adds the hint a local server that does not answer needs.
func (c *Client) describe(err error) string {
	if c.cfg.IsLocal() {
		return fmt.Sprintf("%v. Is the local server running at %s? (e.g. `ollama serve` or LM Studio's local server)", err, c.cfg.BaseURL)
	}
	return err.Error()
}

// pointer follows a path of keys and numeric indexes into decoded JSON; a
// missing stop yields nil.
func pointer(value any, path ...any) any {
	for _, step := range path {
		switch s := step.(type) {
		case string:
			m, ok := value.(map[string]any)
			if !ok {
				return nil
			}
			value = m[s]
		case int:
			a, ok := value.([]any)
			if !ok || s < 0 || s >= len(a) {
				return nil
			}
			value = a[s]
		}
	}
	return value
}

// compact is value as one line, for an error message.
func compact(value any) string {
	out, err := json.Marshal(value)
	if err != nil {
		return fmt.Sprint(value)
	}
	return string(out)
}

func truncate(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	var b strings.Builder
	count := 0
	for _, r := range s {
		if count == n {
			break
		}
		b.WriteRune(r)
		count++
	}
	return b.String() + "…"
}

// ParseModels reads model ids from a `/models` response. OpenAI and Anthropic
// use `{ "data": [{ "id": … }] }`; some gateways answer with a bare array or
// `name` instead of `id`, so those are accepted too. Sorted by lowercase and
// de-duplicated for a stable picker.
func ParseModels(v any) []string {
	var items []any
	switch value := v.(type) {
	case map[string]any:
		if data, ok := value["data"].([]any); ok {
			items = data
		}
	case []any:
		items = value
	}
	models := []string{}
	for _, item := range items {
		var id string
		switch m := item.(type) {
		case map[string]any:
			if s, ok := m["id"].(string); ok {
				id = s
			} else if s, ok := m["name"].(string); ok {
				id = s
			}
		case string:
			id = m
		}
		if id = strings.TrimSpace(id); id != "" {
			models = append(models, id)
		}
	}
	lower := func(s string) string { return strings.ToLower(s) }
	slices.SortStableFunc(models, func(a, b string) int { return strings.Compare(lower(a), lower(b)) })
	return slices.Compact(models)
}
