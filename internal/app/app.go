package app

import (
	"log"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"

	"github.com/butageek/taskbud/internal/db"
	"github.com/butageek/taskbud/internal/settings"
)

// Identifier is the bundle identifier of every Taskbud release. Names are
// contracts: it decides where users' data lives (DataDir) and what the
// installer and updater rely on.
const Identifier = "dev.taskbud.app"

// DataDir is where Taskbud keeps taskbud.db and settings.json:
// `%APPDATA%\dev.taskbud.app` (os.UserConfigDir + Identifier) — where the
// Tauri releases kept them, so an upgrade finds everything in place. The
// uninstaller's -PurgeData removes that folder.
func DataDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, Identifier), nil
}

// HotkeyRegister is the desktop's global-shortcut register: mygo's in
// production, a fake in tests.
type HotkeyRegister interface {
	// UnregisterAll drops every shortcut the app holds.
	UnregisterAll()
	// Register claims accel — in either syntax hotkey.Normalize reads — for
	// quick capture.
	Register(accel string) error
}

// App is what the shell shares: the database, the settings, the hotkey
// register, the updater and the quick-capture trigger.
type App struct {
	DB           *db.DB
	SettingsPath string
	Hotkeys      HotkeyRegister
	Updater      *Updater

	// saveMu serializes SaveSettings (hotkey re-registration + disk write).
	// It is deliberately separate from the settings value itself, held in an
	// atomic: Settings() must never block behind UnregisterAll/Register,
	// which block on the main UI thread that Settings() callers may be on.
	saveMu      sync.Mutex
	settingsVal atomic.Pointer[settings.Settings]
}

// Open reads what the app needs from its data directory: the settings and the
// database.
func Open(dataDir string, hotkeys HotkeyRegister, updater *Updater) (*App, error) {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, err
	}
	log.Printf("data dir: %s", dataDir)
	settingsPath := filepath.Join(dataDir, "settings.json")
	loaded, err := settings.Load(settingsPath)
	if err != nil {
		return nil, err
	}
	database, err := db.Open(filepath.Join(dataDir, "taskbud.db"))
	if err != nil {
		return nil, err
	}
	a := &App{
		DB:           database,
		SettingsPath: settingsPath,
		Hotkeys:      hotkeys,
		Updater:      updater,
	}
	a.storeSettings(loaded)
	return a, nil
}

// Close releases the database.
func (a *App) Close() error {
	if a.DB != nil {
		return a.DB.Close()
	}
	return nil
}

// Settings is the settings as last loaded or saved. It only loads the
// atomic pointer, so it never waits on a save in progress.
func (a *App) Settings() settings.Settings {
	if p := a.settingsVal.Load(); p != nil {
		return *p
	}
	return settings.Default()
}

// storeSettings publishes s as the current settings.
func (a *App) storeSettings(s settings.Settings) {
	a.settingsVal.Store(&s)
}
