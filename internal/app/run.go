package app

import (
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"

	"github.com/butageek/taskbud/internal/hotkey"
	"github.com/butageek/taskbud/internal/models"
	"github.com/butageek/taskbud/internal/update"
)

// QuickCapture resets the quick-capture window's form: the global hotkey and
// the tray's item send it before showing that window.
var QuickCapture = mygo.NewEvent[struct{}]("quick-capture")

// TaskCreated carries a newly inserted task to every page. The quick-capture
// window creates tasks through the service without keeping a task store, so
// the main window learns about them through this event.
var TaskCreated = mygo.NewEvent[models.TaskResult]("taskbud:task-created")

// RevealTask asks the main window's page to open a task: expand its path,
// select it, open the detail panel and focus its row.
var RevealTask = mygo.NewEvent[string]("taskbud:reveal-task")

// UpdateEvent carries the updater's state to the settings dialog and the
// startup toast (payload: update.View).
var UpdateEvent = mygo.NewEvent[update.View]("taskbud:update")

// stateKey is the main window's WindowOptions.StateKey.
const stateKey = "main"

// showFallback shows the window this long after it was made if its page never
// became ready: launching the app must always show the window, even when the
// webview cannot load it.
const showFallback = 8 * time.Second

// Options is what main hands Run.
type Options struct {
	// Frontend is the built UI: the files of dist/.
	Frontend fs.FS
	// TrayIcon is the tray's icon, a 32×32 PNG.
	TrayIcon []byte
	// DataDir is where the app keeps its files (DataDir).
	DataDir string
}

// Run wires the app into mygo and blocks until it quits: the frontend, the
// bound service, the single-instance handover, and — once the desktop is up —
// the window, the tray, the hotkey and the first update check.
func Run(a *App, o Options) error {
	web, err := fs.Sub(o.Frontend, "dist")
	if err != nil {
		return err
	}
	mygo.SetFrontend(web)
	if err := mygo.Protocol.Handle(pageScheme, withCSP(mygo.FileServer(web))); err != nil {
		return err
	}
	s := &shell{app: a}
	// The hotkey register needs the shell its key press will act on.
	a.Hotkeys = mygoHotkeys{s}
	api := NewService(a)
	api.openTask = s.openTask
	mygo.BindAs("Api", api)
	// No menu bar: the window never had one (mygo installs a default one).
	mygo.App.SetMenu(nil)
	mygo.App.SetWindowStateStore(WindowStates{Dir: o.DataDir, ScaleOf: ScreenScale})

	mygo.App.OnSecondInstance(func(args []string, _ string) { s.secondLaunch(args) })
	// OnClose lets the quit's closes through: the user's close hides to the
	// tray, a quit must reach every window.
	mygo.App.OnBeforeQuit(func(*mygo.QuitEvent) { s.quitting.Store(true) })
	mygo.App.OnQuit(func() { Trace("RunEvent::Exit pid=%d", os.Getpid()) })
	mygo.App.WhenReady(func() {
		if err := s.setup(o); err != nil {
			if errors.Is(err, errReported) {
				// Its reason is already on the user's screen; the dialog's
				// goroutine exits the app once they close it.
				return
			}
			log.Printf("error while building Taskbud: %v", err)
			Trace("setup failed: %v", err)
			mygo.App.Exit(1)
		}
	})
	return mygo.App.Run()
}

// errReported is setup's answer when it told the user itself what is wrong
// and is waiting for them to read it: there is nothing left to log or to do
// but exit once they close the message.
var errReported = errors.New("reported to the user")

// noWebView2 is what a Windows without the WebView2 Runtime is told. Every
// release of Taskbud has needed the runtime (the Tauri ones crashed without
// it); saying so is the least the app can do.
const noWebView2 = "Taskbud shows its window with the Microsoft Edge WebView2 Runtime, which this " +
	"Windows installation does not have.\n\nInstall it from Microsoft —\n" +
	"https://developer.microsoft.com/microsoft-edge/webview2/\n\n" +
	"— or update Microsoft Edge, which brings it, then start Taskbud again."

// shell is the desktop side of the app: its windows and tray, and whether a
// quit is under way.
type shell struct {
	app *App
	win *mygo.Window
	// capture is the small floating quick-capture window, kept loaded but
	// hidden: the global hotkey and the tray show it without the main window.
	capture        *mygo.Window
	captureReady   atomic.Bool
	capturePending atomic.Bool
	// tray is nil once the tray could not be made: closing the window then
	// quits, as there is nowhere to hide it to.
	tray     *mygo.Tray
	quitting atomic.Bool
}

// setup builds the window, the tray and the hotkey once mygo is ready, then
// schedules the first update check — the tray's menu, the hotkey and the
// check, in the order the Tauri shell set them up.
func (s *shell) setup(o Options) error {
	// mygo panics when a window showing a page is asked of a platform that
	// has no webview; the user gets a message instead.
	if !mygo.WebViewAvailable() {
		log.Print("no WebView2 Runtime: cannot show the window")
		Trace("setup failed: no WebView2 Runtime")
		go func() {
			mygo.Dialog.Error("Taskbud cannot start", noWebView2)
			mygo.App.Exit(1)
		}()
		return errReported
	}
	s.win = s.newWindow()
	s.capture = s.newCaptureWindow()
	tray, err := s.newTray(o.TrayIcon, s.app.Settings().Hotkey)
	if err != nil {
		return err
	}
	s.tray = tray
	s.registerHotkey(s.app.Settings().Hotkey)
	s.app.Updater.Start()
	return nil
}

// newWindow makes the main window, hidden until its page is ready so dark
// mode paints before the reveal, with the size and limits every release had.
func (s *shell) newWindow() *mygo.Window {
	win := mygo.NewWindow(mygo.WindowOptions{
		Title:           "Taskbud",
		URL:             pageURL(),
		Width:           1280,
		Height:          800,
		MinWidth:        900,
		MinHeight:       600,
		StateKey:        stateKey,
		Hidden:          true,
		BackgroundColor: "light-dark(#ffffff, #191919)",
	})
	win.OnReadyToShow(func() {
		Trace("the page is ready; showing the window")
		win.Show()
	})
	// A safety net in case the page never became ready (no WebView2, a
	// failed load): the window shows as it is.
	time.AfterFunc(showFallback, func() {
		if !win.IsDestroyed() && !win.IsVisible() {
			log.Print("the page did not become ready; showing the window as it is")
			win.Show()
		}
	})
	win.OnClose(func(e *mygo.CloseEvent) {
		Trace("CloseRequested")
		if s.quitting.Load() || !s.app.Settings().CloseToTray || s.tray == nil {
			return
		}
		log.Print("hiding to tray")
		e.PreventDefault()
		win.Hide()
	})
	return win
}

// showMain brings the window back, wherever it was: minimized, hidden to the
// tray, or behind another window.
func (s *shell) showMain() {
	if c := s.capture; c != nil && !c.IsDestroyed() && c.IsVisible() {
		c.Hide()
	}
	w := s.win
	if w == nil || w.IsDestroyed() {
		log.Print("main window not found")
		return
	}
	if w.IsMinimized() {
		w.Restore()
	}
	if !w.IsVisible() {
		w.Show()
	}
	w.Focus()
}

// quickCapture shows the quick-capture window alone. The main window stays
// hidden in the tray: quick capture is a floating panel, not a state of the
// main window.
func (s *shell) quickCapture() {
	if s.capture == nil || s.capture.IsDestroyed() {
		log.Print("capture window not found")
		return
	}
	if !s.captureReady.Load() {
		// The hotkey can arrive before the hidden page finished loading;
		// show it as soon as OnReadyToShow says it is painted.
		s.capturePending.Store(true)
		return
	}
	s.showCapture()
}

// newCaptureWindow makes the small floating quick-capture panel. It is a
// mygo panel: above every app, out of the taskbar and app switcher, frameless
// and centered on the display the pointer is on when shown. Its page reports
// its own height (FitContent), so the metadata chips grow the card without
// leaving empty space when there are none.
func (s *shell) newCaptureWindow() *mygo.Window {
	win := mygo.NewWindow(captureWindowOptions())
	win.OnReadyToShow(func() {
		s.captureReady.Store(true)
		if s.capturePending.Swap(false) {
			s.showCapture()
		}
	})
	win.OnClose(func(e *mygo.CloseEvent) {
		if s.quitting.Load() {
			return
		}
		e.PreventDefault()
		win.Hide()
	})
	// Clicking anywhere else dismisses the palette, as launchers do.
	win.OnBlur(func() {
		if !s.quitting.Load() {
			win.Hide()
		}
	})
	return win
}

func captureWindowOptions() mygo.WindowOptions {
	return mygo.WindowOptions{
		Title:           "Taskbud Quick Capture",
		URL:             captureURL(),
		Width:           captureWidth,
		Height:          56,
		FitContent:      true,
		Panel:           true,
		Frameless:       true,
		CornerRadius:    12,
		DisableResize:   true,
		Hidden:          true,
		BackgroundColor: "light-dark(#ffffff, #191919)",
	}
}

// showCapture resets the capture form, centers the panel near the top of the
// display the pointer is on, and focuses it.
func (s *shell) showCapture() {
	w := s.capture
	if w == nil || w.IsDestroyed() {
		return
	}
	if err := QuickCapture.Emit(w, struct{}{}); err != nil {
		log.Printf("quick-capture event: %v", err)
	}
	width, height := w.Size()
	d := mygo.Screen.DisplayNearestPoint(mygo.Screen.CursorScreenPoint())
	w.SetPosition(
		d.WorkArea.X+(d.WorkArea.Width-width)/2,
		d.WorkArea.Y+(d.WorkArea.Height-height)/4,
	)
	w.Show()
	w.Focus()
}

// openTask brings the main window forward and asks its page to open id.
// The standalone quick-capture panel calls it after adding a task.
func (s *shell) openTask(id string) {
	if id == "" {
		return
	}
	w := s.win
	if w == nil || w.IsDestroyed() {
		log.Print("main window not found")
		return
	}
	s.showMain()
	if err := RevealTask.Emit(w, id); err != nil {
		log.Printf("taskbud:reveal-task event: %v", err)
	}
}

// newTray makes the tray icon: a left click opens the window, the right
// click's menu offers Open / Quick capture / Quit.
func (s *shell) newTray(icon []byte, accel string) (*mygo.Tray, error) {
	capture := mygo.MenuItem{Label: "Quick capture", Click: func(*mygo.MenuItem, *mygo.Window) { s.quickCapture() }}
	// The hotkey is shown beside the item; a key mygo cannot register is
	// left out rather than displayed misleadingly.
	if normalized, err := hotkey.Normalize(accel); err == nil {
		capture.Accelerator = normalized
	}
	menu := mygo.NewMenu([]*mygo.MenuItem{
		{Label: "Open Taskbud", Click: func(*mygo.MenuItem, *mygo.Window) { s.showMain() }},
		&capture,
		mygo.Separator(),
		{Label: "Quit Taskbud", Click: func(*mygo.MenuItem, *mygo.Window) { s.quit("tray Quit") }},
	})
	tray, err := mygo.NewTray(mygo.TrayOptions{ID: "main", Icon: icon, ToolTip: "Taskbud"})
	if err != nil {
		return nil, err
	}
	// The menu belongs to the right click, and the left click opens the
	// window: mygo shows a tray's menu on a click when it has one, so it is
	// set only while it is shown.
	tray.OnClick(s.showMain)
	tray.OnRightClick(func() {
		tray.SetMenu(menu)
		tray.PopUpMenu()
		tray.SetMenu(nil)
	})
	return tray, nil
}

// registerHotkey claims the quick-capture accelerator. One that cannot be
// registered (taken by another app, a key mygo does not know) is reported
// and skipped: the tray still offers quick capture.
func (s *shell) registerHotkey(accel string) {
	if err := s.app.Hotkeys.Register(accel); err != nil {
		log.Printf("could not register global shortcut %s: %v (quick capture still available from the tray)", accel, err)
		return
	}
	log.Printf("registered global shortcut %s", accel)
}

// secondLaunch is a later launch of the exe (Start menu, the installer): its
// arguments were handed over. `--quit` is the installer's and uninstaller's
// clean stop — the tray's own Quit, icon removed, no ghost left behind.
// Anything else is a normal launch: show the window.
func (s *shell) secondLaunch(args []string) {
	Trace("second_launch args=%v", args)
	if slices.Contains(args, "--quit") {
		s.quit("--quit")
		return
	}
	s.showMain()
}

// quit is the one way the app exits on purpose: mygo's normal quit, which
// saves the window state and removes the tray icon.
func (s *shell) quit(why string) {
	Trace("exit requested (%s)", why)
	mygo.App.Quit()
	Trace("App.Quit returned")
}

// mygoHotkeys is HotkeyRegister on mygo.GlobalShortcut: the quick-capture
// accelerator, normalized to the syntax mygo parses. A key press shows the
// shell's window and asks its page for a capture.
type mygoHotkeys struct{ shell *shell }

func (mygoHotkeys) UnregisterAll() { mygo.GlobalShortcut.UnregisterAll() }

func (h mygoHotkeys) Register(accel string) error {
	normalized, err := hotkey.Normalize(accel)
	if err != nil {
		return err
	}
	return mygo.GlobalShortcut.Register(normalized, func() {
		log.Print("quick capture hotkey")
		h.shell.quickCapture()
	})
}

// pageScheme serves the UI. It is named after the framework the Tauri
// releases used on purpose: WebView2 keeps localStorage by origin, and the
// UI's preferences (the view, the filter, which rows are collapsed, the
// theme) live in localStorage under http://tauri.localhost. Serving the same
// origin from the same user data folder (WebView2DataDir) carries them over.
const pageScheme = "tauri"

// pageURL is where the main window loads the UI from: a development build
// follows MYGO_DEV_URL (a Vite dev server); a release serves the embedded
// files under pageScheme.
func pageURL() string {
	if mygo.IsDev() && os.Getenv("MYGO_DEV_URL") != "" {
		return "/"
	}
	return pageScheme + "://localhost/"
}

// captureWidth is the quick-capture panel's width in DIPs; its page renders
// the same fixed-width card, so FitContent changes only its height.
const captureWidth = 560

// captureURL is where the quick-capture window loads its page from. The
// frontend picks the standalone capture view from this path instead of the
// main app.
func captureURL() string {
	if mygo.IsDev() && os.Getenv("MYGO_DEV_URL") != "" {
		return "/capture"
	}
	return pageScheme + "://localhost/capture"
}

// contentSecurityPolicy is the webview's, as the Tauri releases shipped it
// (tauri.conf.json's security.csp) without Tauri's own schemes: the page runs
// its own scripts and nothing else, and reaches no network — every backend
// call goes through the Go service. It rides on the served documents as a
// header; the runtime mygo injects is the host's, not the page's, and is not
// subject to it.
const contentSecurityPolicy = "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'"

func withCSP(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", contentSecurityPolicy)
		next.ServeHTTP(w, r)
	})
}

// KeepWebView2Profile points WebView2 at the user data folder the Tauri
// releases used, %LOCALAPPDATA%\dev.taskbud.app\EBWebView, where the UI's
// localStorage lives: with the same origin (pageScheme) that is what keeps
// it across the upgrade. mygo takes the folder from WebView2's own
// environment variable when, as here, no loader DLL sits beside the exe; a
// folder set in the environment is left alone.
func KeepWebView2Profile() {
	if os.Getenv("WEBVIEW2_USER_DATA_FOLDER") != "" {
		return
	}
	local := os.Getenv("LOCALAPPDATA")
	if local == "" {
		return
	}
	_ = os.Setenv("WEBVIEW2_USER_DATA_FOLDER", filepath.Join(local, Identifier, "EBWebView"))
}
