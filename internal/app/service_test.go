package app

import (
	"context"
	"errors"
	"io"
	"log"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"

	"github.com/butageek/taskbud/internal/models"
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
		Theme:       "Dark",
		Hotkey:      "alt+q",
		CloseToTray: false,
	}
	saved, err := s.SaveSettings(context.Background(), in)
	if err != nil {
		t.Fatal(err)
	}
	want := settings.Settings{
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

// blockingHotkeys blocks inside Register until released, standing in for
// mygo's register, which blocks on the main UI thread.
type blockingHotkeys struct {
	entered chan struct{}
	release chan struct{}
	once    sync.Once
}

func (b *blockingHotkeys) UnregisterAll() {}

func (b *blockingHotkeys) Register(string) error {
	b.once.Do(func() { close(b.entered) })
	<-b.release
	return nil
}

func TestSettingsDoesNotBlockWhileSaveSettingsRegistersTheHotkey(t *testing.T) {
	a, s, _ := newTestApp(t)
	blocker := &blockingHotkeys{entered: make(chan struct{}), release: make(chan struct{})}
	a.Hotkeys = blocker
	in := settings.Default()
	in.Hotkey = "Ctrl+K"
	saved := make(chan error, 1)
	go func() {
		_, err := s.SaveSettings(context.Background(), in)
		saved <- err
	}()
	select {
	case <-blocker.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("SaveSettings never reached hotkey registration")
	}
	// On the old single-lock design this call deadlocked: the main thread
	// (win.OnClose) asked for Settings() while the save held the lock across
	// a main-thread hotkey registration.
	got := make(chan settings.Settings, 1)
	go func() { got <- a.Settings() }()
	select {
	case current := <-got:
		if current.Hotkey != "Alt+Q" {
			t.Fatalf("settings during the blocked save = %+v, want the previous Alt+Q", current)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Settings() blocked behind SaveSettings")
	}
	close(blocker.release)
	if err := <-saved; err != nil {
		t.Fatal(err)
	}
	if got := a.Settings(); got.Hotkey != "Ctrl+K" {
		t.Fatalf("settings after the save = %+v", got)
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
}

func TestOpenTaskBringsTheMainWindowForward(t *testing.T) {
	_, s, _ := newTestApp(t)
	// Without the shell wired (unit tests) the call is a safe no-op.
	if err := s.OpenTask(context.Background(), "task-1"); err != nil {
		t.Fatal(err)
	}
	var got string
	s.openTask = func(id string) { got = id }
	if err := s.OpenTask(context.Background(), "task-42"); err != nil || got != "task-42" {
		t.Fatalf("OpenTask = %q, %v", got, err)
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
