package update

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNewerVersionsAreDetectedNumerically(t *testing.T) {
	for _, c := range [][2]string{{"v0.5.0", "0.4.9"}, {"0.4.2", "v0.4.1"}, {"1.0.0", "0.9.9"}, {"0.10.0", "v0.9.0"}, {"0.2.10", "0.2.9"}} {
		if !IsNewer(c[0], c[1]) {
			t.Errorf("IsNewer(%q, %q) should be true", c[0], c[1])
		}
	}
}

func TestSameOlderAndUnparseableAreNotNewer(t *testing.T) {
	for _, c := range [][2]string{
		{"v0.4.0", "0.4.0"}, {"v0.3.9", "0.4.0"}, {"garbage", "0.4.0"}, {"v0.5.0-beta", "0.4.0"},
		{"", "0.4.0"}, {"0.5", "0.4.9"}, {"0.5.0", "0.4"}, {"0.5.0.1", "0.4.0"}, {"-1.0.0", "0.4.0"},
	} {
		if IsNewer(c[0], c[1]) {
			t.Errorf("IsNewer(%q, %q) should be false", c[0], c[1])
		}
	}
}

func TestParsesAndStripsVersions(t *testing.T) {
	if got := StripV("v0.3.0"); got != "0.3.0" {
		t.Errorf("StripV = %q", got)
	}
	if got := StripV(" V1.2.3 "); got != "1.2.3" {
		t.Errorf("StripV = %q", got)
	}
	if got := StripV("0.3.0"); got != "0.3.0" {
		t.Errorf("StripV = %q", got)
	}
	if got := StripV("vvV1.0.0"); got != "1.0.0" {
		t.Errorf("StripV strips every v: %q", got)
	}
	if v, ok := ParseVersion("1.2.3"); !ok || v != [3]uint64{1, 2, 3} {
		t.Errorf("ParseVersion(1.2.3) = %v, %v", v, ok)
	}
	for _, bad := range []string{"v1.2.3", "1.2", "1.2.3.4", "a.b.c", "1.2.3-rc1", "", " 1.2.3.5", "1.2.-3", "0x10.0.0"} {
		if _, ok := ParseVersion(bad); ok {
			t.Errorf("ParseVersion(%q) should fail", bad)
		}
	}
	if _, ok := ParseVersion(" 1.2.3 "); !ok {
		t.Error("ParseVersion trims")
	}
	if _, ok := ParseVersion(Current); !ok {
		t.Errorf("%q", Current)
	}
}

func TestReadsTheTagNameLenientlyButNotFromGarbage(t *testing.T) {
	if tag, err := LatestTag(`{"tag_name":"v0.1.1","name":"…","assets":[]}`); err != nil || tag != "v0.1.1" {
		t.Errorf("tag = %q, %v", tag, err)
	}
	if tag, err := LatestTag(`{"tag_name": " v0.2.0 "}`); err != nil || tag != "v0.2.0" {
		t.Errorf("tag = %q, %v", tag, err)
	}
	for _, bad := range []string{`{"tag_name":"  "}`, `{"message":"rate limit"}`, `<html>404</html>`, ``, `{"tag_name":5}`, `{"tag_name":null}`, `[]`} {
		if _, err := LatestTag(bad); err == nil {
			t.Errorf("LatestTag(%q) should fail", bad)
		} else if !strings.HasPrefix(err.Error(), "update: ") {
			t.Errorf("error %q lacks the update prefix", err)
		}
	}
}

func TestClassifiesATagAgainstTheRunningVersion(t *testing.T) {
	if got := Classify("v0.1.1", "0.1.0"); got != (State{Kind: Available, Version: "0.1.1"}) {
		t.Errorf("newer: %+v", got)
	}
	if got := Classify("0.1.0", "0.1.0"); got != (State{Kind: UpToDate}) {
		t.Errorf("same: %+v", got)
	}
	if got := Classify("v0.0.9", "0.1.0"); got != (State{Kind: UpToDate}) {
		t.Errorf("older than a dev build: %+v", got)
	}
	if got := Classify("nightly", "0.1.0"); got != (State{Kind: Failed, Reason: `tag "nightly" is not a version`}) {
		t.Errorf("not a version: %+v", got)
	}
	if got := Classify("v0.2.0-rc1", "0.1.0"); got != (State{Kind: Failed, Reason: `tag "v0.2.0-rc1" is not a version`}) {
		t.Errorf("prerelease: %+v", got)
	}
	if _, ok := (State{Kind: Available, Version: "1.0.0"}).Pending(); !ok {
		t.Error("Available has a pending version")
	}
	if _, ok := (State{Kind: UpToDate}).Pending(); ok {
		t.Error("UpToDate has none")
	}
}

func TestInstallButtonFollowsTheState(t *testing.T) {
	for _, state := range []State{{Kind: Unknown}, {Kind: Checking}, {Kind: UpToDate}, {Kind: Failed, Reason: "x"}} {
		if action, ok := InstallButton(state); ok {
			t.Errorf("%+v should offer no button, got %+v", state, action)
		}
	}
	action, ok := InstallButton(State{Kind: Available, Version: "0.1.1"})
	if !ok || action != (InstallAction{Label: "Install update v0.1.1", Enabled: true}) {
		t.Errorf("available: %+v, %v", action, ok)
	}
	action, ok = InstallButton(State{Kind: Installing, Version: "0.1.1"})
	if !ok || action != (InstallAction{Label: "Installing v0.1.1…", Enabled: false}) {
		t.Errorf("installing: %+v, %v", action, ok)
	}
	// A failed install can be retried.
	action, ok = InstallButton(State{Kind: InstallFailed, Version: "0.1.1"})
	if !ok || action != (InstallAction{Label: "Install update v0.1.1", Enabled: true}) {
		t.Errorf("install failed: %+v, %v", action, ok)
	}
}

func TestStatusLinesExplainEveryState(t *testing.T) {
	Current = "0.10.0"
	t.Cleanup(func() { Current = "0.0.0" })

	if line, ok := StatusLine(State{Kind: Unknown}); ok {
		t.Errorf("Unknown has no line, got %q", line)
	}
	if line, _ := StatusLine(State{Kind: Checking}); line != "Checking for updates…" {
		t.Errorf("Checking: %q", line)
	}
	if line, _ := StatusLine(State{Kind: UpToDate}); line != "Up to date (v0.10.0)" {
		t.Errorf("UpToDate: %q", line)
	}
	if line, _ := StatusLine(State{Kind: Available, Version: "0.9.0"}); line != "v0.9.0 available (running v0.10.0)" {
		t.Errorf("Available: %q", line)
	}
	if line, _ := StatusLine(State{Kind: Failed, Reason: "rate limited"}); line != "Update check failed: rate limited" {
		t.Errorf("Failed: %q", line)
	}
	installing, ok := StatusLine(State{Kind: Installing, Version: "0.9.0"})
	if !ok || !strings.Contains(installing, "restarts") {
		t.Errorf("Installing: %q", installing)
	}
	failed, ok := StatusLine(State{Kind: InstallFailed, Version: "0.9.0"})
	if !ok || !strings.Contains(failed, "update.log") || !strings.Contains(failed, InstallDir) {
		t.Errorf("InstallFailed: %q", failed)
	}
}

func TestTheViewMirrorsTheStateAndSerializesCamelCase(t *testing.T) {
	Current = "0.10.0"
	t.Cleanup(func() { Current = "0.0.0" })

	available := ViewOf(State{Kind: Available, Version: "0.9.0"})
	if available.State != "available" || available.Version == nil || *available.Version != "0.9.0" || available.Current != "0.10.0" {
		t.Errorf("view = %+v", available)
	}
	data, err := json.Marshal(available)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"state":"available"`, `"version":"0.9.0"`, `"install":{`, `"enabled":true`} {
		if !strings.Contains(string(data), want) {
			t.Errorf("%s lacks %s", data, want)
		}
	}
	for kind, want := range map[Kind]Kind{
		Unknown: "unknown", Checking: "checking", UpToDate: "up_to_date", Failed: "failed",
		Installing: "installing", InstallFailed: "install_failed",
	} {
		if got := ViewOf(State{Kind: kind, Version: "0.9.0", Reason: "x"}).State; got != want {
			t.Errorf("kind %v → %q", kind, got)
		}
	}
	none := ViewOf(State{Kind: Unknown})
	if none.Install != nil || none.Version != nil || none.Status != nil {
		t.Errorf("Unknown view = %+v", none)
	}
	if data, _ := json.Marshal(none); !strings.Contains(string(data), `"version":null`) || !strings.Contains(string(data), `"install":null`) {
		t.Errorf("Unknown view = %s", data)
	}
}

func TestLatestReleaseTagAsksGitHubWithAUserAgent(t *testing.T) {
	var got *http.Request
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r
		_, _ = w.Write([]byte(`{"tag_name":"v0.11.0"}`))
	}))
	defer srv.Close()
	original := LatestURL
	t.Cleanup(func() { LatestURL = original })
	LatestURL = srv.URL
	Current = "0.10.0"
	t.Cleanup(func() { Current = "0.0.0" })

	tag, err := LatestReleaseTag()
	if err != nil || tag != "v0.11.0" {
		t.Fatalf("tag = %q, %v", tag, err)
	}
	if got.Header.Get("User-Agent") != "taskbud/0.10.0" || got.Header.Get("Accept") != "application/vnd.github+json" {
		t.Errorf("headers = %v", got.Header)
	}

	// An unreachable host and a non-JSON body are errors, never panics.
	LatestURL = "http://127.0.0.1:1"
	if _, err := LatestReleaseTag(); !isUpdateErr(err) || !strings.Contains(err.Error(), "cannot reach GitHub") {
		t.Errorf("unreachable: %v", err)
	}
	LatestURL = srv.URL
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("<html>")) })
	if _, err := LatestReleaseTag(); !isUpdateErr(err) || !strings.Contains(err.Error(), "unexpected release document") {
		t.Errorf("garbage: %v", err)
	}
}

func isUpdateErr(err error) bool {
	var e Error
	return errors.As(err, &e)
}
