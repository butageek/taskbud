package app

import (
	"context"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"

	"github.com/egoist/mygo"

	"github.com/butageek/taskbud/internal/llm"
	"github.com/butageek/taskbud/internal/models"
	"github.com/butageek/taskbud/internal/secret"
	"github.com/butageek/taskbud/internal/settings"
	"github.com/butageek/taskbud/internal/update"
)

// quiet silences the standard logger for one test.
func quiet(t *testing.T) {
	t.Helper()
	old := log.Writer()
	log.SetOutput(io.Discard)
	t.Cleanup(func() { log.SetOutput(old) })
}

// withoutKeyEnv unsets the key variables for one test.
func withoutKeyEnv(t *testing.T) {
	t.Helper()
	for _, name := range []string{"TASKBUD_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"} {
		old, had := os.LookupEnv(name)
		if err := os.Unsetenv(name); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if had {
				_ = os.Setenv(name, old)
			}
		})
	}
}

// fakeHotkeys records what the shell is asked to register.
type fakeHotkeys struct {
	mu      sync.Mutex
	calls   []string
	current string
	fail    map[string]error
}

func (f *fakeHotkeys) UnregisterAll() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "unregisterAll")
	f.current = ""
}

func (f *fakeHotkeys) Register(accel string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "register "+accel)
	if err := f.fail[accel]; err != nil {
		return err
	}
	f.current = accel
	return nil
}

func (f *fakeHotkeys) snapshot() (calls []string, current string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...), f.current
}

func newTestApp(t *testing.T) (*App, *Service, *fakeHotkeys) {
	t.Helper()
	quiet(t)
	withoutKeyEnv(t)
	keys := &fakeHotkeys{fail: map[string]error{}}
	a, err := Open(t.TempDir(), keys, NewUpdater(nil))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = a.Close() })
	return a, NewService(a), keys
}

func TestOpenKeepsTheDataDirectoryLayout(t *testing.T) {
	a, s, _ := newTestApp(t)
	dataDir := filepath.Dir(a.SettingsPath)
	if filepath.Base(a.SettingsPath) != "settings.json" {
		t.Errorf("settings path = %q", a.SettingsPath)
	}
	// The database sits beside the settings, as in every release.
	if _, err := os.Stat(filepath.Join(dataDir, "taskbud.db")); err != nil {
		t.Errorf("taskbud.db: %v", err)
	}
	got, err := s.GetSettings(context.Background())
	if err != nil || got != settings.Default() {
		t.Fatalf("fresh settings = %+v, %v", got, err)
	}
	dir, err := DataDir()
	if err != nil || filepath.Base(dir) != Identifier {
		t.Fatalf("data dir = %q, %v", dir, err)
	}
}

func TestSaveSettingsNormalizesAndPersists(t *testing.T) {
	a, s, keys := newTestApp(t)
	in := settings.Settings{
		LLM:         llm.Config{Provider: "", Label: " Anthropic ", BaseURL: " https://api.anthropic.com/v1/ ", Model: " claude "},
		Theme:       "Dark",
		Hotkey:      "alt+q",
		CloseToTray: false,
	}
	saved, err := s.SaveSettings(context.Background(), in)
	if err != nil {
		t.Fatal(err)
	}
	want := settings.Settings{
		LLM:         llm.Config{Provider: "openai", Label: "Anthropic", BaseURL: "https://api.anthropic.com/v1", Model: "claude"},
		Theme:       "system",
		Hotkey:      "Alt+Q",
		CloseToTray: false,
	}
	if saved != want {
		t.Fatalf("saved = %+v", saved)
	}
	// On disk, and in memory.
	onDisk, err := settings.Load(a.SettingsPath)
	if err != nil || onDisk != want {
		t.Fatalf("on disk = %+v, %v", onDisk, err)
	}
	if got, _ := s.GetSettings(context.Background()); got != want {
		t.Fatalf("memory = %+v", got)
	}
	// The hotkey did not change once normalized: the register is untouched.
	if calls, _ := keys.snapshot(); len(calls) != 0 {
		t.Fatalf("hotkey calls = %v", calls)
	}
	// A change does re-register.
	changed := want
	changed.Hotkey = "Ctrl+ArrowUp" // the Tauri spelling of Ctrl+Up
	if _, err := s.SaveSettings(context.Background(), changed); err != nil {
		t.Fatal(err)
	}
	if calls, current := keys.snapshot(); !reflect.DeepEqual(calls, []string{"unregisterAll", "register Ctrl+Up"}) || current != "Ctrl+Up" {
		t.Fatalf("hotkey calls = %v, current = %q", calls, current)
	}
}

func TestSaveSettingsRefusesAnUnregistrableHotkey(t *testing.T) {
	a, s, keys := newTestApp(t)
	in := settings.Default()
	in.Hotkey = "Ctrl+Pause"
	_, err := s.SaveSettings(context.Background(), in)
	var validation *models.ValidationError
	if !errors.As(err, &validation) {
		t.Fatalf("err = %v (%T)", err, err)
	}
	want := `invalid shortcut "Ctrl+Pause" — "Ctrl+Pause": unknown key "pause"; use accelerator syntax, e.g. Alt+Q, Ctrl+Shift+Space`
	if validation.Msg != want {
		t.Fatalf("msg = %q", validation.Msg)
	}
	if _, err := os.Stat(a.SettingsPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a refused save wrote %s", a.SettingsPath)
	}
	if calls, _ := keys.snapshot(); len(calls) != 0 {
		t.Fatalf("hotkey calls = %v", calls)
	}
}

func TestSaveSettingsKeepsTheWorkingHotkeyWhenAChangeFails(t *testing.T) {
	a, s, keys := newTestApp(t)
	keys.fail["Ctrl+Shift+Space"] = errors.New("the shortcut is taken by another app")
	in := settings.Default()
	in.Hotkey = "Ctrl+Shift+Space"
	_, err := s.SaveSettings(context.Background(), in)
	var validation *models.ValidationError
	if !errors.As(err, &validation) || validation.Msg != `could not register shortcut "Ctrl+Shift+Space": the shortcut is taken by another app` {
		t.Fatalf("err = %v", err)
	}
	// The previous hotkey is back, and nothing was saved.
	if calls, _ := keys.snapshot(); !reflect.DeepEqual(calls, []string{"unregisterAll", "register Ctrl+Shift+Space", "register Alt+Q"}) {
		t.Fatalf("hotkey calls = %v", calls)
	}
	if _, err := os.Stat(a.SettingsPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a failed save must not write the file")
	}
	if got, _ := s.GetSettings(context.Background()); got != settings.Default() {
		t.Fatalf("memory = %+v", got)
	}

	// A file that cannot be written rolls the hotkey back as well.
	keys.fail = map[string]error{}
	a.SettingsPath = filepath.Join(t.TempDir(), "settings.json")
	if err := os.Mkdir(a.SettingsPath, 0o755); err != nil { // a directory where the file should go
		t.Fatal(err)
	}
	in.Hotkey = "Ctrl+K"
	_, err = s.SaveSettings(context.Background(), in)
	if err == nil {
		t.Fatal("saving over a directory should fail")
	}
	if calls, current := keys.snapshot(); current != "Alt+Q" || calls[len(calls)-1] != "register Alt+Q" {
		t.Fatalf("hotkey calls = %v, current = %q", calls, current)
	}
	if got, _ := s.GetSettings(context.Background()); got != settings.Default() {
		t.Fatalf("memory = %+v", got)
	}
}

func TestAPIKeyMethodsDefaultToTheConfiguredProvider(t *testing.T) {
	_, s, _ := newTestApp(t)
	status, err := s.APIKeyStatus(context.Background(), nil)
	if err != nil || status != (APIKeyStatus{Configured: false, Source: secret.SourceNone, IsLocal: false}) {
		t.Fatalf("status = %+v, %v", status, err)
	}
	t.Setenv("ANTHROPIC_API_KEY", "sk-ant-env")
	if status, _ := s.APIKeyStatus(context.Background(), ptr(" anthropic ")); status != (APIKeyStatus{Configured: true, Source: secret.SourceEnv, IsLocal: false}) {
		t.Fatalf("anthropic status = %+v", status)
	}
	if status, _ := s.APIKeyStatus(context.Background(), ptr("  ")); status.Source != secret.SourceNone {
		t.Fatalf("a blank provider means the configured one (openai): %+v", status)
	}
	t.Setenv("OPENAI_API_KEY", "sk-openai-env")
	if status, _ := s.APIKeyStatus(context.Background(), nil); !status.Configured || status.Source != secret.SourceEnv {
		t.Fatalf("openai status = %+v", status)
	}

	// The saved settings decide isLocal, not the provider asked for.
	a := s.app
	local := settings.Default()
	local.LLM.BaseURL = "http://localhost:1234/v1"
	if _, err := s.SaveSettings(context.Background(), local); err != nil {
		t.Fatal(err)
	}
	if status, _ := s.APIKeyStatus(context.Background(), ptr("anthropic")); !status.IsLocal {
		t.Fatalf("a local configured server is local: %+v", status)
	}
	_ = a

	// Set and clear go to the credential store under the default provider; on
	// this platform there may be none, which is an error naming the store.
	err = s.SetAPIKey(context.Background(), "  sk-new  ", nil)
	var storeErr secret.Error
	if err != nil && !errors.As(err, &storeErr) {
		t.Fatalf("SetAPIKey err = %v", err)
	}
	if err := s.SetAPIKey(context.Background(), "   ", nil); err != nil && !errors.As(err, &storeErr) {
		t.Fatalf("a blank key clears: %v", err)
	}
	if err := s.ClearAPIKey(context.Background(), nil); err == nil {
		// With a store, the key just cleared is gone.
		if source := secret.APIKeySource("openai"); source == secret.SourceKeychain {
			t.Fatal("the key should be gone")
		}
	}
}

func TestLlmClientsResolveKeysAndValidateInput(t *testing.T) {
	_, s, _ := newTestApp(t)
	ctx := context.Background()
	var last *http.Request
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		last = r
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/v1/models" {
			_, _ = w.Write([]byte(`{"data":[{"id":"m"}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"OK"}}]}`))
	}))
	defer srv.Close()
	cfg := llm.DefaultConfig()
	cfg.BaseURL = srv.URL + "/v1"
	// A provider that is not on this machine, served by the same test
	// server: the name decides whether a key is sent.
	_, port, _ := net.SplitHostPort(srv.Listener.Addr().String())
	oldTransport := llm.DefaultTransport
	llm.DefaultTransport = &http.Transport{
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, "127.0.0.1:"+port)
		},
	}
	t.Cleanup(func() { llm.DefaultTransport = oldTransport })
	remote := cfg
	remote.BaseURL = "http://llm.test/v1"

	noURL := cfg
	noURL.BaseURL = "  "
	if _, err := s.TestLlm(ctx, &noURL, nil); err == nil || err.Error() != "base URL is required" {
		t.Fatalf("no base URL: %v", err)
	}
	emptyModel := cfg
	emptyModel.Model = " "
	if _, err := s.TestLlm(ctx, &emptyModel, nil); err == nil || err.Error() != "model is required" {
		t.Fatalf("no model: %v", err)
	}
	// ListModels needs no model.
	if models, err := s.ListModels(ctx, &emptyModel, nil); err != nil || len(models) != 1 {
		t.Fatalf("ListModels = %v, %v", models, err)
	}
	if last.URL.Path != "/v1/models" {
		t.Fatalf("path = %s", last.URL.Path)
	}

	// A passed key wins; otherwise the saved one (none here); a blank pass
	// counts as none.
	out, err := s.TestLlm(ctx, &cfg, ptr(" sk-passed "))
	if err != nil || out != "OK" {
		t.Fatalf("TestLlm = %q, %v", out, err)
	}
	if last.Header.Get("Authorization") != "Bearer sk-passed" || last.URL.Path != "/v1/chat/completions" {
		t.Fatalf("request = %v %s", last.Header, last.URL.Path)
	}
	if _, err := s.TestLlm(ctx, &cfg, ptr("   ")); err != nil || last.Header.Get("Authorization") != "" {
		t.Fatalf("blank key: %v, auth %q", err, last.Header.Get("Authorization"))
	}
	// The environment stands in for a missing saved key.
	t.Setenv("OPENAI_API_KEY", "sk-env")
	if _, err := s.TestLlm(ctx, &remote, nil); err != nil || last.Header.Get("Authorization") != "Bearer sk-env" {
		t.Fatalf("env key: %v, auth %q", err, last.Header.Get("Authorization"))
	}
	// A local server never sends a key — nor does whitespace around a
	// loopback URL make a cloud key go to localhost... the reverse: a cloud
	// URL with localhost in its query is not local.
	local := cfg
	local.BaseURL = "  " + srv.URL + "/v1  "
	if _, err := s.TestLlm(ctx, &local, nil); err != nil || last.Header.Get("Authorization") != "" {
		t.Fatalf("local server: %v, auth %q", err, last.Header.Get("Authorization"))
	}
	sneaky := remote
	sneaky.BaseURL = "http://llm.test/v1?host=localhost"
	if _, err := s.TestLlm(ctx, &sneaky, nil); err != nil || last.Header.Get("Authorization") != "Bearer sk-env" {
		t.Fatalf("remote server: %v, auth %q", err, last.Header.Get("Authorization"))
	}
}

func TestTaskMethodsAreTheStore(t *testing.T) {
	_, s, _ := newTestApp(t)
	ctx := context.Background()
	created, err := s.CreateTask(ctx, models.CreateTaskInput{Title: "Write quarterly report"})
	if err != nil || created.Task.Title != "Write quarterly report" || len(created.KeyUpdates) != 0 || len(created.Changed) != 0 {
		t.Fatalf("CreateTask = %+v, %v", created, err)
	}
	// A tri-state patch through the service: null clears.
	var patch models.UpdateTaskInput
	patch.Notes = models.ValuePatch("n")
	patch.DueDate = models.ValuePatch("2030-01-02")
	updated, err := s.UpdateTask(ctx, created.Task.ID, patch)
	if err != nil || updated.Task.Notes != "n" || updated.Task.DueDate == nil {
		t.Fatalf("UpdateTask = %+v, %v", updated, err)
	}
	if tasks, err := s.ListTasks(ctx, nil); err != nil || len(tasks) != 1 {
		t.Fatalf("ListTasks = %+v, %v", tasks, err)
	}
	if hits, err := s.SearchTasks(ctx, "quarterly", nil); err != nil || len(hits) != 1 {
		t.Fatalf("SearchTasks = %+v, %v", hits, err)
	}
	if hits, err := s.SearchTasks(ctx, "quarterly", ptr(0)); err != nil || len(hits) != 0 {
		t.Fatalf("SearchTasks limit 0 = %+v, %v", hits, err)
	}
	if _, err := s.UpdateTask(ctx, "missing", models.UpdateTaskInput{}); err == nil {
		t.Fatal("patching a missing task fails")
	}
	moved, err := s.MoveTask(ctx, models.MoveTaskInput{ID: created.Task.ID})
	if err != nil || moved.Task.ID != created.Task.ID {
		t.Fatalf("MoveTask = %+v, %v", moved, err)
	}
	removed, err := s.DeleteTask(ctx, created.Task.ID)
	if err != nil || len(removed) != 1 {
		t.Fatalf("DeleteTask = %v, %v", removed, err)
	}
	if presets, err := s.LlmPresets(ctx); err != nil || len(presets) != 4 {
		t.Fatalf("LlmPresets = %v, %v", presets, err)
	}
}

func TestUpdateMethodsDriveTheUpdater(t *testing.T) {
	_, s, _ := newTestApp(t)
	f := &fakeUpdate{u: s.app.Updater}
	f.tag, f.fetchErr = "v9.0.0", nil
	f.u.fetchTag = func() (string, error) { return f.tag, f.fetchErr }
	// The emitted views are the check goroutine's completion signal: Set
	// stores the state before ViewOf reads update.Current, so awaiting the
	// state alone leaves the goroutine racing the next test's write to it.
	emitted := make(chan update.View, 8)
	f.u.emit = func(v update.View) { emitted <- v }
	ctx := context.Background()

	if err := s.InstallUpdate(ctx); !errors.Is(err, update.ErrNoUpdate) {
		t.Fatalf("install without an update: %v", err)
	}
	if view, _ := s.GetUpdateState(ctx); view.State != update.Unknown {
		t.Fatalf("state = %+v", view)
	}
	if err := s.CheckForUpdates(ctx); err != nil {
		t.Fatal(err)
	}
	await(t, "the check", func() bool {
		select {
		case v := <-emitted:
			return v.State == update.Available
		default:
			return false
		}
	})
	if view, _ := s.GetUpdateState(ctx); view.State != update.Available || view.Version == nil || *view.Version != "9.0.0" {
		t.Fatalf("state = %+v", view)
	}
}

func TestServiceBindsWithMygo(t *testing.T) {
	_, s, _ := newTestApp(t)
	// BindAs validates every exported method's parameter and return types
	// against mygo's IPC/tsgen rules and panics on any incompatible signature.
	mygo.BindAs("Api", s)
}

func ptr[T any](v T) *T { return &v }
