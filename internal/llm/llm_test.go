package llm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"
)

func decode(t *testing.T, s string) any {
	t.Helper()
	var v any
	if err := json.Unmarshal([]byte(s), &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestParsesModelListsLeniently(t *testing.T) {
	data := decode(t, `{"data": [{"id": "b"}, {"id": "a"}, {"id": "a"}, {"display_name": "x"}]}`)
	if got := ParseModels(data); len(got) != 2 || got[0] != "a" || got[1] != "b" {
		t.Errorf("data list = %v", got)
	}
	bare := decode(t, `["qwen:7b", "llama3:latest"]`)
	if got := ParseModels(bare); len(got) != 2 || got[0] != "llama3:latest" || got[1] != "qwen:7b" {
		t.Errorf("bare array = %v", got)
	}
	names := decode(t, `{"data": [{"name": "m2"}, {"id": "m1"}]}`)
	if got := ParseModels(names); len(got) != 2 || got[0] != "m1" || got[1] != "m2" {
		t.Errorf("names = %v", got)
	}
	for _, empty := range []string{`{"data": []}`, `{"error": "nope"}`, `null`, `"x"`, `{"data": [{"id": "  "}]}`} {
		if got := ParseModels(decode(t, empty)); len(got) != 0 {
			t.Errorf("%s = %v, want none", empty, got)
		}
	}
	// Sorted by lowercase, duplicates (after lowercasing the sort key) adjacent.
	mixed := decode(t, `["B", "a", "b", "A"]`)
	if got := ParseModels(mixed); strings.Join(got, ",") != "a,A,B,b" {
		t.Errorf("mixed = %v", got)
	}
}

func TestPresetsAreSane(t *testing.T) {
	presets := Presets()
	anyLocal := false
	for _, p := range presets {
		anyLocal = anyLocal || p.IsLocal()
	}
	if !anyLocal {
		t.Fatal("a preset should be local")
	}
	if len(presets) != 4 || presets[0] != DefaultConfig() {
		t.Fatalf("presets = %+v", presets)
	}
	c := DefaultConfig()
	c.BaseURL = "http://localhost:1234/v1/"
	c.Normalize()
	if c.BaseURL != "http://localhost:1234/v1" {
		t.Fatalf("base URL = %q", c.BaseURL)
	}
	c = Config{BaseURL: " https://x.test/v1/ ", Model: " m ", Label: " L ", Provider: ""}
	c.Normalize()
	if c != (Config{Provider: "openai", Label: "L", BaseURL: "https://x.test/v1", Model: "m"}) {
		t.Fatalf("normalized = %+v", c)
	}
}

func TestIsLocalParsesHostOnly(t *testing.T) {
	cfg := func(url string) Config { return Config{BaseURL: url} }
	for _, local := range []string{
		"http://localhost:11434/v1",
		"http://127.0.0.1:8080/v1",
		"http://[::1]:11434/v1",
		"http://0.0.0.0:1234/v1",
		"http://user:pw@localhost:1234/v1",
		"localhost:1234/v1",
		"HTTP://LOCALHOST/v1",
	} {
		if !cfg(local).IsLocal() {
			t.Errorf("%q should be local", local)
		}
	}
	for _, remote := range []string{
		"https://api.openai.com/v1",
		"https://evil.example/v1?host=localhost",
		"https://localhost.evil.example/v1",
		"https://evil.test@localhost.example/v1",
		"https://api.anthropic.com/v1#localhost",
		"",
	} {
		if cfg(remote).IsLocal() {
			t.Errorf("%q should not be local", remote)
		}
	}
}

// A fake OpenAI-compatible server.
type fakeServer struct {
	srv    *httptest.Server
	calls  []request
	status int
	body   string
}

type request struct {
	method, path, auth, key, version, contentType string
	body                                          map[string]any
}

func newFake(t *testing.T, handler func(w http.ResponseWriter, r request, n int)) *fakeServer {
	t.Helper()
	f := &fakeServer{}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		req := request{
			method: r.Method, path: r.URL.RequestURI(), auth: r.Header.Get("Authorization"),
			key: r.Header.Get("x-api-key"), version: r.Header.Get("anthropic-version"), contentType: r.Header.Get("Content-Type"),
		}
		if r.Body != nil {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			req.body = body
		}
		f.calls = append(f.calls, req)
		handler(w, req, len(f.calls))
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func chatOK(content string) func(http.ResponseWriter, request, int) {
	return func(w http.ResponseWriter, r request, _ int) {
		if r.body["response_format"] != nil {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"message":"response_format is not supported"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":` + jsonQuote(content) + `}}]}`))
	}
}

func jsonQuote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func TestCompleteRetriesWithoutJSONModeOnHTTP400(t *testing.T) {
	f := newFake(t, chatOK("hello"))
	c := New(DefaultConfig(), "sk-test")
	c.cfg.BaseURL = f.srv.URL
	out, err := c.Complete(context.Background(), "sys", "usr")
	if err != nil || out != "hello" {
		t.Fatalf("Complete = %q, %v", out, err)
	}
	if len(f.calls) != 2 {
		t.Fatalf("calls = %+v", f.calls)
	}
	first := f.calls[0]
	if first.method != "POST" || first.path != "/chat/completions" || first.auth != "Bearer sk-test" || first.contentType != "application/json" {
		t.Errorf("request = %+v", first)
	}
	if first.body["model"] != "gpt-4o-mini" || first.body["temperature"] != 0.3 || first.body["response_format"] == nil {
		t.Errorf("body = %+v", first.body)
	}
	msgs, _ := first.body["messages"].([]any)
	if len(msgs) != 2 {
		t.Errorf("messages = %+v", msgs)
	}
	if f.calls[1].body["response_format"] != nil {
		t.Errorf("retry body = %+v", f.calls[1].body)
	}
}

func TestPingAndLocalServerHints(t *testing.T) {
	f := newFake(t, chatOK("  OK, said the model at length, and more, and more, and more, and more, and more, and more!  "))
	c := New(Config{Provider: "openai", BaseURL: f.srv.URL}, "")
	c.cfg.BaseURL = f.srv.URL // as if configured
	out, err := c.Ping(context.Background())
	// Trimmed, then cut to 80 characters with an ellipsis.
	if err != nil || !strings.HasPrefix(out, "OK, said the model") || utf8.RuneCountInString(out) != 81 || !strings.HasSuffix(out, "…") {
		t.Fatalf("Ping = %q (%d runes), %v", out, utf8.RuneCountInString(out), err)
	}
	if got := truncate("héllo wörld", 6); got != "héllo …" {
		t.Errorf("truncate = %q", got)
	}
	if got := truncate("short", 10); got != "short" {
		t.Errorf("truncate = %q", got)
	}
	if f.calls[0].body["response_format"] != nil {
		t.Errorf("ping is not a JSON-mode request: %+v", f.calls[0].body)
	}

	// A local server that is down explains itself; a remote one does not add the hint.
	down := New(Config{Provider: "openai", BaseURL: "http://127.0.0.1:1/v1"}, "")
	down.http.CloseIdleConnections()
	_, err = down.Ping(context.Background())
	var llmErr Error
	if !errors.As(err, &llmErr) || !strings.Contains(string(llmErr), "Is the local server running at http://127.0.0.1:1/v1?") {
		t.Errorf("local error = %v", err)
	}
	remote := New(Config{Provider: "openai", BaseURL: "http://203.0.113.1:1/v1"}, "")
	remote.http.Timeout = 1
	_, err = remote.Ping(context.Background())
	if !errors.As(err, &llmErr) || strings.Contains(string(llmErr), "Is the local server") {
		t.Errorf("remote error = %v", err)
	}
}

func TestProviderErrorsCarryHints(t *testing.T) {
	for _, c := range []struct {
		status int
		hint   string
	}{
		{401, " (check the API key)"}, {403, " (check the API key)"}, {404, " (check the base URL and model name)"}, {429, " (rate limited; try again shortly)"}, {500, ""},
	} {
		f := newFake(t, func(w http.ResponseWriter, r request, _ int) {
			w.WriteHeader(c.status)
			_, _ = w.Write([]byte("  boom from the provider  "))
		})
		client := New(DefaultConfig(), "k")
		client.cfg.BaseURL = f.srv.URL
		_, err := client.Complete(context.Background(), "s", "u")
		want := fmt.Sprintf("HTTP %d%s: boom from the provider", c.status, c.hint)
		if err == nil || err.Error() != want {
			t.Errorf("status %d: err = %v, want %q", c.status, err, want)
		}
	}
	// A 200 that is not JSON, and one of the wrong shape.
	f := newFake(t, func(w http.ResponseWriter, r request, n int) {
		if n == 1 {
			_, _ = w.Write([]byte("<html>not json</html>"))
			return
		}
		_, _ = w.Write([]byte(`{"choices": []}`))
	})
	client := New(DefaultConfig(), "k")
	client.cfg.BaseURL = f.srv.URL
	_, err := client.Ping(context.Background())
	if err == nil || !strings.HasPrefix(err.Error(), "invalid JSON from provider: ") {
		t.Errorf("non-JSON: err = %v", err)
	}
	_, err = client.Ping(context.Background())
	if err == nil || err.Error() != `unexpected response shape: {"choices":[]}` {
		t.Errorf("shape: err = %v", err)
	}
}

func TestListModelsAndAnthropic(t *testing.T) {
	f := newFake(t, func(w http.ResponseWriter, r request, _ int) {
		w.Header().Set("Content-Type", "application/json")
		switch r.path {
		case "/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"gpt-4o-mini"}]}`))
		case "/models?limit=1000":
			_, _ = w.Write([]byte(`{"data":[{"id":"claude-sonnet-4-5"}]}`))
		case "/messages":
			_, _ = w.Write([]byte(`{"content":[{"type":"text","text":"claude says hi"}]}`))
		default:
			http.NotFound(w, nil)
		}
	})
	openai := New(DefaultConfig(), "sk-1")
	openai.cfg.BaseURL = f.srv.URL
	models, err := openai.ListModels(context.Background())
	if err != nil || len(models) != 1 || models[0] != "gpt-4o-mini" || f.calls[0].auth != "Bearer sk-1" || f.calls[0].method != "GET" {
		t.Fatalf("ListModels = %v, %v (%+v)", models, err, f.calls[0])
	}

	anthropic := New(Config{Provider: "anthropic", BaseURL: f.srv.URL, Model: "claude-sonnet-4-5"}, "sk-ant")
	models, err = anthropic.ListModels(context.Background())
	if err != nil || len(models) != 1 || models[0] != "claude-sonnet-4-5" {
		t.Fatalf("anthropic ListModels = %v, %v", models, err)
	}
	if call := f.calls[1]; call.key != "sk-ant" || call.version != "2023-06-01" || call.path != "/models?limit=1000" {
		t.Errorf("anthropic models request = %+v", call)
	}
	out, err := anthropic.Complete(context.Background(), "sys", "usr")
	if err != nil || out != "claude says hi" {
		t.Fatalf("anthropic Complete = %q, %v", out, err)
	}
	call := f.calls[2]
	if call.key != "sk-ant" || call.version != "2023-06-01" || call.body["max_tokens"] != float64(1500) || call.body["system"] != "sys" || call.body["response_format"] != nil {
		t.Errorf("anthropic messages request = %+v", call)
	}

	// A local server sends no Authorization header, and an empty list is an error.
	local := New(Config{Provider: "openai", BaseURL: f.srv.URL}, "")
	local.cfg.BaseURL = f.srv.URL
	if _, err := local.ListModels(context.Background()); err != nil {
		t.Fatal(err)
	}
	if f.calls[3].auth != "" {
		t.Errorf("a local server needs no key: %+v", f.calls[3])
	}
	empty := newFake(t, func(w http.ResponseWriter, r request, _ int) { _, _ = w.Write([]byte(`{"data": []}`)) })
	none := New(Config{Provider: "openai", BaseURL: empty.srv.URL}, "k")
	if _, err := none.ListModels(context.Background()); err == nil || !strings.Contains(err.Error(), "listed no models — check the base URL and API key") {
		t.Errorf("empty list: err = %v", err)
	}
}

func TestClientConfigIsNormalized(t *testing.T) {
	c := New(Config{BaseURL: " https://x.test/ ", Model: "m"}, " k ")
	if c.Config() != (Config{Provider: "openai", Label: "", BaseURL: "https://x.test", Model: "m"}) || c.apiKey != "k" {
		t.Fatalf("cfg = %+v, key = %q", c.Config(), c.apiKey)
	}
}

func TestEmptyStringCompletionIsAccepted(t *testing.T) {
	f := newFake(t, func(w http.ResponseWriter, r request, _ int) {
		w.Header().Set("Content-Type", "application/json")
		if r.path == "/messages" {
			_, _ = w.Write([]byte(`{"content":[{"type":"text","text":""}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":""}}]}`))
	})
	oai := New(Config{Provider: "openai", BaseURL: f.srv.URL, Model: "m"}, "k")
	if out, err := oai.Complete(context.Background(), "s", "u"); err != nil || out != "" {
		t.Fatalf("openai empty completion = %q, %v", out, err)
	}
	ant := New(Config{Provider: "anthropic", BaseURL: f.srv.URL, Model: "m"}, "k")
	if out, err := ant.Complete(context.Background(), "s", "u"); err != nil || out != "" {
		t.Fatalf("anthropic empty completion = %q, %v", out, err)
	}
}
