package app

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/butageek/taskbud/internal/update"
)

func TestInstallerCommandDownloadsThenRunsTheOfficialInstallerAsAFile(t *testing.T) {
	script := installerScript()
	// Runs as a file: `irm | iex` cannot carry a param() block on PS 5.1 —
	// and that 5.1 fallback needs -UseBasicParsing.
	if !strings.HasPrefix(script, "$ErrorActionPreference = 'Stop';") {
		t.Errorf("script = %q", script)
	}
	if want := "irm " + InstallerURL + " -UseBasicParsing -OutFile $p"; !strings.Contains(script, want) {
		t.Errorf("script lacks %q: %q", want, script)
	}
	// Stock PS 5.1 defaults to TLS 1.0, which GitHub refuses: TLS 1.2 must
	// be enabled before the download, not after it (inside install.ps1).
	tls := "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12"
	tlsAt, irmAt := strings.Index(script, tls), strings.Index(script, "irm "+InstallerURL)
	if tlsAt < 0 {
		t.Errorf("script does not enable TLS 1.2: %q", script)
	} else if irmAt < 0 || tlsAt > irmAt {
		t.Errorf("TLS 1.2 is enabled at %d but irm runs at %d: %q", tlsAt, irmAt, script)
	}
	for _, want := range []string{"& $p", "finally", "Remove-Item -LiteralPath $p"} {
		if !strings.Contains(script, want) {
			t.Errorf("script lacks %q: %q", want, script)
		}
	}
	if strings.Contains(script, "| iex") {
		t.Errorf("script pipes into iex: %q", script)
	}
	if installerScript() != script {
		t.Error("the script is not deterministic")
	}
	if strings.Contains(script, "\n") {
		t.Error("the script must be one -Command argument")
	}

	args := installerArgs()
	want := []string{"-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"}
	if len(args) != 6 {
		t.Fatalf("args = %v", args)
	}
	for i := range want {
		if args[i] != want[i] {
			t.Errorf("args[%d] = %q, want %q", i, args[i], want[i])
		}
	}
	if args[5] != script {
		t.Errorf("args[5] = %q", args[5])
	}
	if !strings.HasSuffix(InstallerURL, "main/tools/install.ps1") || !strings.Contains(InstallerURL, update.Repo) {
		t.Errorf("installer URL = %q", InstallerURL)
	}
}

func TestTheLogLivesNextToTheExe(t *testing.T) {
	t.Setenv("LOCALAPPDATA", filepath.Join(t.TempDir(), "Local"))
	log := UpdateLogPath()
	if filepath.Base(log) != "update.log" {
		t.Errorf("log = %q", log)
	}
	if dir := filepath.Base(filepath.Dir(log)); dir != update.InstallDir {
		t.Errorf("log dir = %q, want %q", dir, update.InstallDir)
	}
	// Without LOCALAPPDATA the log still has somewhere to go.
	t.Setenv("LOCALAPPDATA", "")
	if fallback := UpdateLogPath(); filepath.Base(filepath.Dir(fallback)) != update.InstallDir || !strings.HasPrefix(fallback, os.TempDir()) {
		t.Errorf("fallback log = %q (temp is %q)", fallback, os.TempDir())
	}
	// appendUpdateLog creates the folder and appends.
	path := filepath.Join(t.TempDir(), "a", "b", "update.log")
	appendUpdateLog(path, "one")
	appendUpdateLog(path, "two")
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "one\ntwo\n" {
		t.Fatalf("log = %q, %v", data, err)
	}
}

// ---- the updater's state machine, with a fake feed and installer ----

type fakeUpdate struct {
	u        *Updater
	tag      string
	fetchErr error
	fetches  atomic.Int64
	block    chan struct{} // makes fetchTag wait until closed, when not nil

	spawns    atomic.Int64
	spawnErr  error
	waitErr   error
	installer chan error // when not nil, wait reports what it receives from it

	mu    sync.Mutex
	views []update.View
}

func newFakeUpdate(t *testing.T) *fakeUpdate {
	t.Helper()
	f := &fakeUpdate{}
	logPath := filepath.Join(t.TempDir(), update.InstallDir, "update.log")
	f.u = NewUpdater(func(v update.View) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.views = append(f.views, v)
	})
	f.u.fetchTag = func() (string, error) {
		f.fetches.Add(1)
		if f.block != nil {
			<-f.block
		}
		return f.tag, f.fetchErr
	}
	f.u.spawn = func(string) (func() error, error) {
		f.spawns.Add(1)
		if f.spawnErr != nil {
			return nil, f.spawnErr
		}
		return func() error {
			if f.installer != nil {
				return <-f.installer
			}
			return f.waitErr
		}, nil
	}
	f.u.logPath = func() string { return logPath }
	t.Cleanup(func() {
		if f.installer != nil {
			close(f.installer)
		}
	})
	return f
}

func (f *fakeUpdate) log() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.u.logPath()
}

func (f *fakeUpdate) states() []update.Kind {
	f.mu.Lock()
	defer f.mu.Unlock()
	var kinds []update.Kind
	for _, v := range f.views {
		kinds = append(kinds, v.State)
	}
	return kinds
}

func (f *fakeUpdate) lastView() update.View {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.views) == 0 {
		return update.View{}
	}
	return f.views[len(f.views)-1]
}

func kindsOf(kinds []update.Kind) []string {
	out := make([]string, len(kinds))
	for i, k := range kinds {
		out[i] = string(k)
	}
	return out
}

func await(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(time.Millisecond)
	}
}

func TestUpdaterCheckAnnouncesEveryTransition(t *testing.T) {
	update.Current = "0.10.0"
	t.Cleanup(func() { update.Current = "0.0.0" })

	for _, c := range []struct {
		name     string
		tag      string
		fetchErr error
		want     update.State
	}{
		{"newer", "v0.11.0", nil, update.State{Kind: update.Available, Version: "0.11.0"}},
		{"same", "v0.10.0", nil, update.State{Kind: update.UpToDate}},
		{"older", "v0.9.0", nil, update.State{Kind: update.UpToDate}},
		{"garbage", "nightly", nil, update.State{Kind: update.Failed, Reason: `tag "nightly" is not a version`}},
		{"offline", "", update.Error("cannot reach GitHub: boom"), update.State{Kind: update.Failed, Reason: "update: cannot reach GitHub: boom"}},
	} {
		f := newFakeUpdate(t)
		f.tag, f.fetchErr = c.tag, c.fetchErr
		if got := f.u.State(); got != (update.State{Kind: update.Unknown}) {
			t.Errorf("%s: initial state %+v", c.name, got)
		}
		f.u.Check()
		if got := f.u.State(); got != c.want {
			t.Errorf("%s: state %+v, want %+v", c.name, got, c.want)
		}
		if got, want := strings.Join(kindsOf(f.states()), ","), string(update.Checking)+","+string(c.want.Kind); got != want {
			t.Errorf("%s: announced %s, want %s", c.name, got, want)
		}
		view := f.lastView()
		if view.State != c.want.Kind || view.Current != "0.10.0" || (view.Version != nil) != (c.want.Version != "") {
			t.Errorf("%s: view %+v", c.name, view)
		}
	}
}

func TestUpdaterOneCheckAtATime(t *testing.T) {
	f := newFakeUpdate(t)
	f.block = make(chan struct{})
	f.u.CheckInBackground()
	f.u.CheckInBackground() // a rapid click: left alone
	await(t, "the first check to start", func() bool { return f.fetches.Load() == 1 })
	close(f.block)
	// Wait for the emitted view, not the state: Set stores the state before
	// ViewOf reads update.Current, so the goroutine may still be running
	// when the state alone says it finished.
	await(t, "the check to finish", func() bool { return f.lastView().State == update.Failed })
	if f.fetches.Load() != 1 {
		t.Fatalf("fetches = %d", f.fetches.Load())
	}
	// Afterwards a retry is allowed.
	f.fetchErr = errors.New("offline")
	f.u.Check()
	if f.u.State().Kind != update.Failed || f.fetches.Load() != 2 {
		t.Fatalf("retry: %+v after %d fetches", f.u.State(), f.fetches.Load())
	}
}

func TestUpdaterInstallFollowsTheStates(t *testing.T) {
	quiet(t)
	f := newFakeUpdate(t)
	// Nothing to install.
	if err := f.u.Install(); !errors.Is(err, update.ErrNoUpdate) {
		t.Fatalf("install without an update: %v", err)
	}
	f.tag = "v0.11.0"
	f.u.Check()
	if f.u.State().Kind != update.Available {
		t.Fatalf("state = %+v", f.u.State())
	}

	// The installer cannot start: the reason reaches update.log, the state
	// says the install did not complete, and it can be retried.
	f.spawnErr = errors.New("access is denied")
	err := f.u.Install()
	var updateErr update.Error
	if !errors.As(err, &updateErr) || updateErr != update.Error("cannot start the update installer: access is denied") {
		t.Fatalf("err = %v", err)
	}
	if f.u.State() != (update.State{Kind: update.InstallFailed, Version: "0.11.0"}) {
		t.Fatalf("state = %+v", f.u.State())
	}
	data, readErr := os.ReadFile(f.log())
	if readErr != nil || strings.TrimSpace(string(data)) != "=== Taskbud 0.0.0: update to v0.11.0 did not start — cannot start the update installer: access is denied ===" {
		t.Fatalf("log = %q, %v", data, readErr)
	}
	if action, ok := update.InstallButton(f.u.State()); !ok || !action.Enabled {
		t.Fatal("a failed install can be retried")
	}

	// The installer starts; this process outlives it: it gave up.
	f.spawnErr = nil
	f.installer = make(chan error, 1)
	if err := f.u.Install(); err != nil {
		t.Fatal(err)
	}
	if f.u.State() != (update.State{Kind: update.Installing, Version: "0.11.0"}) {
		t.Fatalf("state = %+v", f.u.State())
	}
	// A second click while it runs changes nothing.
	if err := f.u.Install(); !errors.Is(err, update.ErrInstalling) || f.spawns.Load() != 2 {
		t.Fatalf("double install: %v, spawns = %d", err, f.spawns.Load())
	}
	// Nor does a check.
	f.u.Check()
	if f.fetches.Load() != 1 {
		t.Fatalf("a check ran during an install: %d fetches", f.fetches.Load())
	}
	f.installer <- errors.New("exit status 1")
	await(t, "the early exit to be recorded", func() bool { return f.lastView().State == update.InstallFailed })
	if f.u.State().Version != "0.11.0" {
		t.Fatalf("state = %+v", f.u.State())
	}
	header, _ := os.ReadFile(f.log())
	if !strings.Contains(string(header), "did not start") {
		t.Fatalf("log = %q", header)
	}
}

func TestUpdaterStartWaitsForTheAppToSettle(t *testing.T) {
	f := newFakeUpdate(t)
	if StartupDelay != 3*time.Second || !CheckUpdates {
		t.Fatal("the startup check is three seconds after the tray is up")
	}
	StartupDelay = 30 * time.Millisecond
	t.Cleanup(func() { StartupDelay = 3 * time.Second })
	f.u.Start()
	if f.fetches.Load() != 0 {
		t.Fatal("the check must not run at once")
	}
	await(t, "the startup check", func() bool { return f.lastView().State == update.Failed })
}

func TestUpdaterWithoutALauncherOffWindows(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("this platform launches the installer")
	}
	quiet(t)
	// Off Windows, the production spawn refuses with ErrNotSupported.
	u := NewUpdater(nil)
	u.logPath = func() string { return filepath.Join(t.TempDir(), "update.log") }
	u.Set(update.State{Kind: update.Available, Version: "1.0.0"})
	if err := u.Install(); err == nil {
		t.Fatal("expected Install to refuse off Windows")
	}
}
