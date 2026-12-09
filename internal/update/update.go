// Package update is the in-app update check's pure half: is there a newer
// GitHub release than the running build?
//
// Taskbud ships as a zip on GitHub Releases, so "is there an update" is one
// `releases/latest` lookup compared with Current. The shell
// (internal/app/update.go) owns the goroutines, the events and the installer;
// everything here is pure and unit-tested, and the only network call is a
// plain GET that runs on the caller's goroutine (never the main thread).
//
// It is a 1:1 port of the former Rust `core/src/update.rs`.
package update

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Repo is the `owner/repo` the release feed and the installer come from.
const Repo = "butageek/taskbud"

// InstallDir is where the installer puts the app; `update.log` lives here too.
const InstallDir = "Taskbud"

// LatestURL is the release feed (a variable so tests can point it elsewhere).
var LatestURL = "https://api.github.com/repos/butageek/taskbud/releases/latest"

// Current is the running version, `X.Y.Z`. main sets it from the executable
// (mygo.App.Version, which the build injects) before anything reads it; a
// build without one reports 0.0.0, which any release is newer than.
var Current = "0.0.0"

// Error is an update failure (the Rust `CoreError::Update`).
type Error string

func (e Error) Error() string { return "update: " + string(e) }

// DefaultTransport serves the release check: nil is Go's default. The app
// swaps in mygo's, which follows the system's proxy settings as the webview
// does.
var DefaultTransport http.RoundTripper

// LatestReleaseTag asks GitHub for the newest published release tag
// (`v0.3.0`). Blocking; callers run it off the main thread. A failure is a
// message, never a panic.
func LatestReleaseTag() (string, error) {
	transport := DefaultTransport
	if transport == nil {
		transport = http.DefaultTransport
	}
	client := &http.Client{Timeout: 10 * time.Second, Transport: transport}
	req, err := http.NewRequest(http.MethodGet, LatestURL, nil)
	if err != nil {
		return "", Error("cannot reach GitHub: " + err.Error())
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	// GitHub wants a User-Agent on API calls; this one says who is asking.
	req.Header.Set("User-Agent", "taskbud/"+Current)
	resp, err := client.Do(req)
	if err != nil {
		return "", Error("cannot reach GitHub: " + err.Error())
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return "", Error("unreadable release document: " + err.Error())
	}
	return LatestTag(string(body))
}

// LatestTag reads `tag_name` out of a `releases/latest` document: `v0.1.1`.
func LatestTag(body string) (string, error) {
	var doc map[string]json.RawMessage
	if err := json.Unmarshal([]byte(body), &doc); err != nil {
		return "", Error("unexpected release document: " + err.Error())
	}
	var tag string
	if err := json.Unmarshal(doc["tag_name"], &tag); err != nil {
		return "", Error("no tag_name in the release document")
	}
	if tag = strings.TrimSpace(tag); tag == "" {
		return "", Error("no tag_name in the release document")
	}
	return tag, nil
}

// Kind is the discriminator the UI switches on.
type Kind string

// The states, by their JSON spelling.
const (
	Unknown       Kind = "unknown"
	Checking      Kind = "checking"
	UpToDate      Kind = "up_to_date"
	Available     Kind = "available"
	Failed        Kind = "failed"
	Installing    Kind = "installing"
	InstallFailed Kind = "install_failed"
)

// State is where the updater stands. One check and one install at a time;
// every terminal state can be retried. The zero value is Unknown.
type State struct {
	Kind Kind
	// Version is the release waiting to be installed, being installed, or
	// whose install did not complete (Available, Installing, InstallFailed).
	Version string
	// Reason is why, for Failed.
	Reason string
}

// Pending returns the version one can install (or tried to), if any.
func (s State) Pending() (string, bool) {
	switch s.Kind {
	case Available, Installing, InstallFailed:
		return s.Version, true
	}
	return "", false
}

// Classify says what a release tag means for the running version.
func Classify(latestTag, current string) State {
	latest := StripV(latestTag)
	if _, ok := ParseVersion(latest); !ok {
		return State{Kind: Failed, Reason: fmt.Sprintf("tag %q is not a version", latestTag)}
	}
	if IsNewer(latest, current) {
		return State{Kind: Available, Version: latest}
	}
	return State{Kind: UpToDate}
}

// StripV removes the `v` a tag wears.
func StripV(version string) string {
	return strings.TrimLeft(strings.TrimSpace(version), "vV")
}

// ParseVersion reads `1.2.3` into its three numbers. Exactly three numeric
// parts; garbage, a missing part or a prerelease suffix is not a version, so
// a bad tag is never installed.
func ParseVersion(version string) ([3]uint64, bool) {
	var out [3]uint64
	parts := strings.Split(strings.TrimSpace(version), ".")
	if len(parts) != 3 {
		return out, false
	}
	for i, p := range parts {
		n, err := strconv.ParseUint(p, 10, 64)
		if err != nil {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

// IsNewer is the numeric `major.minor.patch` comparison; a `v` prefix on
// either side is ignored and anything unparseable is "not newer".
func IsNewer(latest, current string) bool {
	l, lok := ParseVersion(StripV(latest))
	c, cok := ParseVersion(StripV(current))
	return lok && cok && (l[0] > c[0] || l[0] == c[0] && (l[1] > c[1] || l[1] == c[1] && l[2] > c[2]))
}

// StatusLine is the one-line status under the version, when there is
// something to say.
func StatusLine(state State) (string, bool) {
	switch state.Kind {
	case Unknown:
		return "", false
	case Checking:
		return "Checking for updates…", true
	case UpToDate:
		return fmt.Sprintf("Up to date (v%s)", Current), true
	case Available:
		return fmt.Sprintf("v%s available (running v%s)", state.Version, Current), true
	case Failed:
		return "Update check failed: " + state.Reason, true
	case Installing:
		return fmt.Sprintf("Installing v%s — Taskbud restarts when it is done", state.Version), true
	case InstallFailed:
		return fmt.Sprintf("Update did not complete — see update.log in %%LOCALAPPDATA%%\\%s", InstallDir), true
	}
	return "", false
}

// InstallAction is the label of the install button and whether it can be
// clicked.
type InstallAction struct {
	Label   string `json:"label"`
	Enabled bool   `json:"enabled"`
}

// InstallButton gives the install button for a state: nothing (false) when
// there is nothing to install.
func InstallButton(state State) (InstallAction, bool) {
	version, ok := state.Pending()
	if !ok {
		return InstallAction{}, false
	}
	if state.Kind == Installing {
		return InstallAction{Label: fmt.Sprintf("Installing v%s…", version), Enabled: false}, true
	}
	return InstallAction{Label: fmt.Sprintf("Install update v%s", version), Enabled: true}, true
}

// View is what the settings dialog shows about updates — State flattened for
// TypeScript.
type View struct {
	// State is the Kind: unknown, checking, up_to_date, available, failed,
	// installing or install_failed.
	State Kind `json:"state"`
	// Version is the release one can install (or tried to), `v` stripped.
	Version *string `json:"version"`
	Current string  `json:"current"`
	Status  *string `json:"status"`
	// Install is the button, when there is one.
	Install *InstallAction `json:"install"`
}

// ViewOf flattens a state for the webview.
func ViewOf(state State) View {
	v := View{State: state.Kind, Current: Current}
	if version, ok := state.Pending(); ok {
		v.Version = &version
	}
	if status, ok := StatusLine(state); ok {
		v.Status = &status
	}
	if action, ok := InstallButton(state); ok {
		v.Install = &action
	}
	return v
}

// ErrNoUpdate is Install's answer when there is nothing to install.
var ErrNoUpdate = errors.New("update: no update is available")

// ErrInstalling is Install's answer to a second click while one runs.
var ErrInstalling = errors.New("update: an update is already being installed")
