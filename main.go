// Taskbud — fast hierarchical todos with list, kanban and timeline views.
//
// The exe is a thin entry point: the flags that run without a window, the
// single-instance handover, and the hand-off to internal/app.Run, which owns
// the desktop. Everything the app does with the user's data lives in
// internal/; the UI it shows is the React app in src/, built into dist/ and
// embedded here.
//
// The build injects the app's identity through mygo's ldflags hooks (see
// scripts/build-exe.mjs): -X github.com/egoist/mygo.packageName=Taskbud,
// .packageVersion=X.Y.Z, .packageIdentifier=dev.taskbud.app, and
// .production=1, which makes a plain `go build` a production build.
package main

import (
	"embed"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/netproxy"

	"github.com/butageek/taskbud/internal/app"
	"github.com/butageek/taskbud/internal/llm"
	"github.com/butageek/taskbud/internal/secret"
	"github.com/butageek/taskbud/internal/update"
)

//go:embed all:dist
var dist embed.FS

//go:embed icons/tray.png
var trayIcon []byte

func main() {
	app.InitTrace()
	args := os.Args[1:]
	app.Trace("starting pid=%d args=%v", os.Getpid(), args)
	update.Current = versionOf(mygo.App.Version())

	// `taskbud.exe --forget-keys` (the uninstaller): clear the credential
	// entries and exit without ever building a window — whether or not an
	// instance is running, as the keys are this user's, not the instance's.
	if slices.Contains(args, "--forget-keys") && !slices.Contains(args, "--quit") {
		secret.ForgetAll()
		return
	}

	// A second launch (Start menu, the installer) hands its arguments to the
	// running instance and exits.
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}
	// `--quit` reached here: no instance was running. Exit at once, without
	// opening the database, the tray or the window.
	if slices.Contains(args, "--quit") {
		if slices.Contains(args, "--forget-keys") {
			secret.ForgetAll()
		}
		app.Trace("exit requested (--quit (no running instance))")
		return
	}

	if err := start(); err != nil {
		log.Printf("error while building Taskbud: %v", err)
		app.Trace("fatal: %v", err)
		os.Exit(1)
	}
}

// start opens the app and runs the desktop until it quits.
func start() error {
	dataDir, err := app.DataDir()
	if err != nil {
		return err
	}
	// Everything mygo persists stays in the data directory, beside the
	// database and the settings: the window state, and crash.log in logs/.
	mygo.App.SetPath(mygo.PathUserData, dataDir)
	logs := filepath.Join(dataDir, "logs")
	mygo.App.SetPath(mygo.PathLogs, logs)
	if err := os.MkdirAll(logs, 0o755); err != nil {
		return err
	}
	app.KeepWebView2Profile()

	// The webview follows the system's proxy settings; so do the app's own
	// requests (the LLM endpoints, the release feed).
	transport := netproxy.Transport()
	llm.DefaultTransport = transport
	update.DefaultTransport = transport

	updater := app.NewUpdater(func(view update.View) {
		if err := app.UpdateEvent.Broadcast(view); err != nil {
			log.Printf("taskbud:update event: %v", err)
		}
	})
	a, err := app.Open(dataDir, nil, updater)
	if err != nil {
		return err
	}
	defer a.Close()
	return app.Run(a, app.Options{Frontend: dist, TrayIcon: trayIcon, DataDir: dataDir})
}

// versionOf is the build's version as update.Current spells it: X.Y.Z, and
// 0.0.0 for a build without one (which any release is newer than).
func versionOf(v string) string {
	if v = strings.TrimSpace(v); v != "" {
		return v
	}
	return "0.0.0"
}
