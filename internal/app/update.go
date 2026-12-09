// Package app is the desktop shell around the domain: the bound service the
// webview calls, the main window, the tray, the quick-capture hotkey, the
// updater's threads and the installer. The pure halves live in the other
// internal/ packages; this one needs a desktop (mygo) for most of it, and
// keeps what can be tested free of it.
//
// It takes the place of the former `src-tauri` crate.
package app

import (
	"errors"
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/butageek/taskbud/internal/update"
)

// Updater is the in-app updater's shell half (AGENTS.md "Updates"): the
// startup check, the events that carry its state to the webview, and the
// in-place upgrade.
//
// Taskbud ships as a zip on GitHub Releases, so applying an update reuses the
// official tools/install.ps1 (the README one-liner) instead of an HTTP/zip
// dependency tree: this spawns PowerShell, which downloads and runs the
// installer; the installer stops this process at its replace step
// (`taskbud.exe --quit`, see the script) and relaunches it. If the installer
// exits while this process is still alive, it gave up before that point
// (download failed, …) and the settings dialog says so next to the version.
type Updater struct {
	mu    sync.Mutex
	state update.State

	// The collaborators, replaceable in tests.
	fetchTag func() (string, error)                            // update.LatestReleaseTag
	spawn    func(version string) (wait func() error, _ error) // spawnInstaller
	emit     func(update.View)                                 // the taskbud:update event
	logPath  func() string                                     // UpdateLogPath
}

// CheckUpdates enables the check after startup (the settings dialog can
// check again at any time).
const CheckUpdates = true

// StartupDelay lets the app settle before the first check (a variable so
// tests need not wait).
var StartupDelay = 3 * time.Second

// NewUpdater makes an updater in the Unknown state that reports every state
// change through emit (nil for none) with the production fetch, installer
// and log.
func NewUpdater(emit func(update.View)) *Updater {
	return &Updater{
		state:    update.State{Kind: update.Unknown},
		fetchTag: update.LatestReleaseTag,
		spawn:    spawnInstaller,
		emit:     emit,
		logPath:  UpdateLogPath,
	}
}

// State is the last known updater state.
func (u *Updater) State() update.State {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.state
}

// View is the state as the settings dialog shows it.
func (u *Updater) View() update.View { return update.ViewOf(u.State()) }

// Start schedules the one check after startup.
func (u *Updater) Start() {
	if !CheckUpdates {
		return
	}
	time.AfterFunc(StartupDelay, u.CheckInBackground)
}

// CheckInBackground runs one check off this goroutine: Checking, then the
// outcome. A check already running, or an install in progress, is left alone,
// so a startup check and a rapid click never spawn duplicate probes or
// clobber an active install.
func (u *Updater) CheckInBackground() {
	if view, ok := u.claimChecking(); ok {
		u.emitView(view)
		go u.check()
	}
}

// Check is CheckInBackground on the caller's goroutine, for tests and for a
// caller that wants the answer first.
func (u *Updater) Check() {
	if view, ok := u.claimChecking(); ok {
		u.emitView(view)
		u.check()
	}
}

// claimChecking atomically takes the Checking state, and returns the view to
// announce when it did.
func (u *Updater) claimChecking() (update.View, bool) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.state.Kind == update.Checking || u.state.Kind == update.Installing {
		return update.View{}, false
	}
	u.state = update.State{Kind: update.Checking}
	return update.ViewOf(u.state), true
}

func (u *Updater) check() {
	var state update.State
	tag, err := u.fetchTag()
	if err != nil {
		state = update.State{Kind: update.Failed, Reason: err.Error()}
	} else {
		state = update.Classify(tag, update.Current)
	}
	u.Set(state)
}

// Set stores a state, then tells the webview: emitting while the state lock
// is held would let a slow webview block a check.
func (u *Updater) Set(state update.State) {
	u.mu.Lock()
	u.state = state
	u.mu.Unlock()
	u.emitView(update.ViewOf(state))
}

// emitView announces a view, when anyone listens.
func (u *Updater) emitView(view update.View) {
	if u.emit != nil {
		u.emit(view)
	}
}

// Install kicks off the in-place upgrade: it spawns the official installer,
// which stops this process at its replace step and relaunches it — this
// process is expected to disappear before the installer exits. If the
// installer exits while we are still alive it gave up before that point, so
// the state becomes InstallFailed and the settings dialog points at the log.
func (u *Updater) Install() error {
	// Claim Installing under the lock so double-clicks cannot spawn two
	// installers at once.
	u.mu.Lock()
	version, ok := u.state.Pending()
	if u.state.Kind == update.Installing {
		ok = false
		u.mu.Unlock()
		return update.ErrInstalling
	}
	if !ok {
		u.mu.Unlock()
		return update.ErrNoUpdate
	}
	u.state = update.State{Kind: update.Installing, Version: version}
	view, spawn := update.ViewOf(u.state), u.spawn
	u.mu.Unlock()
	u.emitView(view)

	wait, err := spawn(version)
	if err != nil {
		return u.installFailed(version, fmt.Sprintf("cannot start the update installer: %v", err))
	}
	go func() {
		err := wait()
		log.Printf("update installer exited early (%v) — see %s", err, u.logPath())
		// Still alive: the installer never reached its replace step.
		u.Set(update.State{Kind: update.InstallFailed, Version: version})
	}()
	return nil
}

// installFailed records an install attempt that did not get off the ground:
// the reason goes into update.log (the dialog points there) and the state
// says the install did not complete, so the click is answered instead of only
// logged.
func (u *Updater) installFailed(version, reason string) error {
	log.Printf("update to v%s did not start: %s — see %s", version, reason, u.logPath())
	appendUpdateLog(u.logPath(), fmt.Sprintf("=== Taskbud %s: update to v%s did not start — %s ===", update.Current, version, reason))
	u.Set(update.State{Kind: update.InstallFailed, Version: version})
	return update.Error(reason)
}

// ErrNotSupported is Install's answer off Windows, where there is no
// installer to run.
var ErrNotSupported = errors.New("in-place updates are installed by tools/install.ps1 on Windows")
