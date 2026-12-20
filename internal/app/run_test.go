package app

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestWindowStatesReadTheTauriFileOnce(t *testing.T) {
	dir := t.TempDir()
	// What a 0.10 release left: bounds in pixels, for its "main" window.
	tauri := `{"main": {"width": 1904, "height": 1024, "x": 372, "y": 190, "prev_x": 372, "prev_y": 190,
		"maximized": false, "visible": true, "decorated": true, "fullscreen": false}}`
	if err := os.WriteFile(filepath.Join(dir, tauriStateFile), []byte(tauri), 0o644); err != nil {
		t.Fatal(err)
	}
	s := WindowStates{Dir: dir, ScaleOf: func(r mygo.Rectangle) float64 { return 1.5 }}
	states, err := s.LoadWindowStates()
	if err != nil {
		t.Fatal(err)
	}
	// The pixels are kept for Windows to restore exactly, and gain their DIPs.
	want := mygo.WindowState{X: 248, Y: 127, Width: 1269, Height: 683, PixelX: 372, PixelY: 190, PixelWidth: 1904, PixelHeight: 1024}
	if got := states["main"]; got != want {
		t.Fatalf("main = %+v\nwant  %+v", got, want)
	}
	if _, ok := states["other"]; ok || len(states) != 1 {
		t.Fatalf("states = %+v", states)
	}

	// Once mygo's own file exists it wins, and the Tauri file is left alone.
	mine := map[string]mygo.WindowState{"main": {X: 1, Y: 2, Width: 3, Height: 4, Maximized: true}}
	if err := s.SaveWindowStates(mine); err != nil {
		t.Fatal(err)
	}
	states, err = s.LoadWindowStates()
	if err != nil || states["main"] != mine["main"] {
		t.Fatalf("states = %+v, %v", states, err)
	}
	if _, err := os.Stat(filepath.Join(dir, tauriStateFile)); err != nil {
		t.Fatalf("the Tauri file should still be there: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, windowStateFile+".tmp")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("the temporary file was left behind: %v", err)
	}
	// The file mygo would have written has the shape it reads.
	data, _ := os.ReadFile(filepath.Join(dir, windowStateFile))
	var round map[string]mygo.WindowState
	if err := json.Unmarshal(data, &round); err != nil || round["main"] != mine["main"] {
		t.Fatalf("file = %s, %v", data, err)
	}
}

func TestWindowStatesWithoutAnyFile(t *testing.T) {
	s := WindowStates{Dir: t.TempDir()}
	states, err := s.LoadWindowStates()
	if err != nil || states != nil {
		t.Fatalf("states = %+v, %v", states, err)
	}
	// A damaged Tauri file is ignored: the window gets its options.
	if err := os.WriteFile(filepath.Join(s.Dir, tauriStateFile), []byte("{"), 0o644); err != nil {
		t.Fatal(err)
	}
	if states, err := s.LoadWindowStates(); err != nil || states != nil {
		t.Fatalf("states = %+v, %v", states, err)
	}
	// A damaged file of mygo's own is reported, as mygo's store would.
	if err := os.WriteFile(filepath.Join(s.Dir, windowStateFile), []byte("nope"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := s.LoadWindowStates(); err == nil {
		t.Fatal("a damaged window-state.json should be reported")
	}
}

func TestTauriStatesConvertBoundsWithTheDisplayScale(t *testing.T) {
	body := `{"a": {"width": 2560, "height": 1440, "x": 0, "y": 0, "maximized": true, "fullscreen": true},
	          "b": {"width": 100, "height": 50, "x": -1920, "y": 100}}`
	asked := 0
	states, err := tauriStates([]byte(body), func(r mygo.Rectangle) float64 {
		asked++
		if r.X < 0 {
			return 2 // the window on the 200% display
		}
		return 1
	})
	if err != nil {
		t.Fatal(err)
	}
	a, b := states["a"], states["b"]
	if a != (mygo.WindowState{Width: 2560, Height: 1440, PixelWidth: 2560, PixelHeight: 1440, Maximized: true, FullScreen: true}) {
		t.Errorf("a = %+v", a)
	}
	if b != (mygo.WindowState{X: -960, Y: 50, Width: 50, Height: 25, PixelX: -1920, PixelY: 100, PixelWidth: 100, PixelHeight: 50}) {
		t.Errorf("b = %+v", b)
	}
	if asked != 2 {
		t.Errorf("scale asked %d times", asked)
	}
	// A scale that is not one (a display that cannot be told) falls back to 1.
	states, _ = tauriStates([]byte(`{"a": {"width": 10, "height": 10, "x": 0, "y": 0}}`), func(mygo.Rectangle) float64 { return 0 })
	if states["a"].Width != 10 {
		t.Errorf("a = %+v", states["a"])
	}
	if _, err := tauriStates([]byte("[]"), nil); err == nil {
		t.Error("a list is not the Tauri file")
	}
	if _, err := tauriStates([]byte(`{"a": {"width": "x"}}`), nil); err == nil {
		t.Error("wrong field types are refused")
	}
}

func TestPageURLAndTheServedPolicy(t *testing.T) {
	// Without a dev server (a release, or a development build on its own):
	// the embedded frontend, under the scheme that keeps the page's origin.
	if pageURL() != "tauri://localhost/" {
		t.Fatalf("pageURL = %q", pageURL())
	}
	t.Setenv("MYGO_DEV_URL", "http://localhost:1420")
	want := "tauri://localhost/"
	if mygo.IsDev() { // as a development build (go run, `mygo dev`) would
		want = "/"
	}
	if pageURL() != want {
		t.Fatalf("pageURL = %q, want %q", pageURL(), want)
	}
	// The policy rides on every response of the handler, the files unchanged.
	files := fstest(t, map[string]string{"index.html": "<!doctype html><title>T</title>", "a.js": "x"})
	srv := httptest.NewServer(withCSP(mygo.FileServer(files)))
	defer srv.Close()
	for path, wantTypes := range map[string][]string{
		"/":      {"text/html"},
		"/a.js":  {"text/javascript", "application/javascript"},
		"/route": {"text/html"},
	} {
		resp, err := http.Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		if got := resp.Header.Get("Content-Security-Policy"); got != contentSecurityPolicy {
			t.Errorf("%s: CSP = %q", path, got)
		}
		ct := resp.Header.Get("Content-Type")
		matched := false
		for _, prefix := range wantTypes {
			if strings.HasPrefix(ct, prefix) {
				matched = true
				break
			}
		}
		if !matched {
			t.Errorf("%s: type = %q (want prefix in %v)", path, ct, wantTypes)
		}
		resp.Body.Close()
	}
	for _, directive := range []string{"default-src 'self'", "script-src 'self'", "connect-src 'self'", "font-src 'self' data:", "img-src 'self' data: blob:"} {
		if !strings.Contains(contentSecurityPolicy, directive) {
			t.Errorf("the policy lacks %q", directive)
		}
	}
	if strings.Contains(contentSecurityPolicy, "unsafe-eval") || !strings.Contains(contentSecurityPolicy, "style-src 'self' 'unsafe-inline'") {
		t.Errorf("policy = %q", contentSecurityPolicy)
	}
}

func TestCaptureWindowIsAFloatingQuickEntryPanel(t *testing.T) {
	// The global shortcut must show only the capture panel: it is a mygo
	// panel (above other apps, out of the taskbar), frameless, sized to its
	// content, and created hidden until the hotkey asks for it.
	opts := captureWindowOptions()
	if !opts.Panel || !opts.Frameless || !opts.Hidden || !opts.FitContent || !opts.DisableResize {
		t.Fatalf("options = %+v", opts)
	}
	if opts.URL != captureURL() || opts.Width != captureWidth || opts.Width <= 0 {
		t.Fatalf("url/size = %q %d", opts.URL, opts.Width)
	}
	if opts.Height != captureHeight || opts.Height <= 0 {
		t.Fatalf("height = %d", opts.Height)
	}
	if opts.BackgroundColor != "light-dark(#ffffff, #191919)" {
		t.Fatalf("background = %q", opts.BackgroundColor)
	}
	if captureURL() != "tauri://localhost/capture" {
		t.Fatalf("captureURL = %q", captureURL())
	}
	t.Setenv("MYGO_DEV_URL", "http://localhost:1420")
	want := "tauri://localhost/capture"
	if mygo.IsDev() {
		want = "/capture"
	}
	if captureURL() != want {
		t.Fatalf("captureURL with dev server = %q, want %q", captureURL(), want)
	}
}

func TestDecideClose(t *testing.T) {
	for _, tc := range []struct {
		name                         string
		quitting, closeToTray, hasTr bool
		want                         closeDecision
	}{
		{"quitting lets the close through", true, true, true, closeAllow},
		{"quitting wins over no-tray", true, false, false, closeAllow},
		{"close-to-tray with a tray hides", false, true, true, closeHide},
		{"close-to-tray off quits instead of stranding capture", false, false, true, closeQuit},
		{"no tray quits instead of stranding capture", false, true, false, closeQuit},
		{"no tray and no close-to-tray quits", false, false, false, closeQuit},
	} {
		if got := decideClose(tc.quitting, tc.closeToTray, tc.hasTr); got != tc.want {
			t.Errorf("%s: decideClose(%v, %v, %v) = %v, want %v", tc.name, tc.quitting, tc.closeToTray, tc.hasTr, got, tc.want)
		}
	}
}

func TestMainFallbackStandsDownOnceThePageIsReady(t *testing.T) {
	// The safety net only stands in for a page that never became ready. Once
	// OnReadyToShow has run, a hidden main window was hidden on purpose
	// (closed to the tray, or quick capture took the screen), so the timer
	// firing later must not pop it back up.
	if !fallbackShows(false, false, false) {
		t.Error("a page that never became ready should fall back to showing the window")
	}
	if fallbackShows(true, false, false) {
		t.Error("a window whose page became ready must stay hidden when the fallback fires")
	}
	if fallbackShows(false, true, false) {
		t.Error("a destroyed window needs no fallback")
	}
	if fallbackShows(false, false, true) {
		t.Error("a window already visible needs no fallback")
	}
}

func TestCapturePositionCentersOnItsDisplay(t *testing.T) {
	d := mygo.Display{WorkArea: mygo.Rectangle{X: 100, Y: 50, Width: 1000, Height: 800}}
	x, y := capturePosition(d, 560, 56)
	if x != 320 || y != 236 {
		t.Fatalf("position = %d,%d, want 320,236", x, y)
	}
	// A display left of the primary has a negative origin; the panel stays
	// inside its work area.
	d = mygo.Display{WorkArea: mygo.Rectangle{X: -1920, Y: 0, Width: 1920, Height: 1080}}
	x, y = capturePosition(d, 560, 56)
	if x != -1240 || y != 256 {
		t.Fatalf("position = %d,%d, want -1240,256", x, y)
	}
}

func TestSameScale(t *testing.T) {
	for _, tc := range []struct {
		a, b float64
		want bool
	}{
		{1, 1, true},
		{1.5, 1.5, true},
		{1.25, 1.2500001, true},
		{1, 1.5, false},
		{1.25, 1.5, false},
		{0, 1, true}, // a display that cannot tell its scale is 100%
		{0, 1.5, false},
	} {
		if got := sameScale(tc.a, tc.b); got != tc.want {
			t.Errorf("sameScale(%v, %v) = %v, want %v", tc.a, tc.b, got, tc.want)
		}
	}
}

// fstest makes an fs.FS of files on disk, as the embedded dist/ is.
func fstest(t *testing.T, files map[string]string) fs.FS {
	t.Helper()
	dir := t.TempDir()
	for name, body := range files {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755); err != nil {
			panic(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			panic(err)
		}
	}
	return os.DirFS(dir)
}

func TestKeepWebView2ProfilePointsAtTheTauriProfile(t *testing.T) {
	t.Setenv("WEBVIEW2_USER_DATA_FOLDER", "")
	t.Setenv("LOCALAPPDATA", filepath.Join(t.TempDir(), "Local"))
	KeepWebView2Profile()
	want := filepath.Join(os.Getenv("LOCALAPPDATA"), Identifier, "EBWebView")
	if got := os.Getenv("WEBVIEW2_USER_DATA_FOLDER"); got != want {
		t.Fatalf("WEBVIEW2_USER_DATA_FOLDER = %q, want %q", got, want)
	}
	// A folder set in the environment (a test, a developer) is left alone.
	t.Setenv("WEBVIEW2_USER_DATA_FOLDER", "elsewhere")
	KeepWebView2Profile()
	if got := os.Getenv("WEBVIEW2_USER_DATA_FOLDER"); got != "elsewhere" {
		t.Fatalf("an explicit folder was replaced: %q", got)
	}
	t.Setenv("WEBVIEW2_USER_DATA_FOLDER", "")
	t.Setenv("LOCALAPPDATA", "")
	KeepWebView2Profile()
	if os.Getenv("WEBVIEW2_USER_DATA_FOLDER") != "" {
		t.Fatal("without LOCALAPPDATA nothing is set")
	}
}

func TestTraceAppendsTimestampedLines(t *testing.T) {
	path := filepath.Join(t.TempDir(), "trace.log")
	t.Setenv(TraceEnv, path)
	Trace("starting pid=%d args=%v", 42, []string{"--quit"})
	Trace("exit requested (%s)", "tray Quit")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
	if len(lines) != 2 {
		t.Fatalf("lines = %q", lines)
	}
	for _, line := range lines {
		// HH:MM:SS.mmm, a space, the message.
		if len(line) < 14 || line[2] != ':' || line[5] != ':' || line[8] != '.' || line[12] != ' ' {
			t.Fatalf("line = %q", line)
		}
	}
	if !strings.HasSuffix(lines[0], " starting pid=42 args=[--quit]") || !strings.HasSuffix(lines[1], " exit requested (tray Quit)") {
		t.Fatalf("lines = %q", lines)
	}
	// Unset, tracing is off and costs nothing.
	t.Setenv(TraceEnv, "")
	_ = os.Remove(path)
	Trace("nothing")
	if _, err := os.Stat(path); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("a trace file was written: %v", err)
	}
}

func TestInitTraceRedirectsTheLogger(t *testing.T) {
	path := filepath.Join(t.TempDir(), "trace.log")
	t.Setenv(TraceEnv, path)
	t.Cleanup(closeTrace)
	if !InitTrace() {
		t.Fatal("InitTrace should report tracing on")
	}
	log.Print("from the logger")
	Trace("from trace")
	data, err := os.ReadFile(path)
	if err != nil || !strings.Contains(string(data), "from the logger") || !strings.Contains(string(data), "from trace") {
		t.Fatalf("log = %q, %v", data, err)
	}
	t.Setenv(TraceEnv, "")
	if InitTrace() {
		t.Fatal("InitTrace should report tracing off")
	}
	t.Setenv(TraceEnv, filepath.Join(t.TempDir(), "missing", "dir", "trace.log"))
	if InitTrace() {
		t.Fatal("a trace file that cannot be opened is not tracing")
	}
}
