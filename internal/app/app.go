package app

import (
	"log"
	"os"
	"path/filepath"
	"sync"

	"github.com/butageek/taskbud/internal/db"
	"github.com/butageek/taskbud/internal/settings"
)

// Identifier is the bundle identifier of every Taskbud release. Names are
// contracts: it decides where users' data lives (DataDir), the name of the
// Windows credentials that hold their API keys (secret.Service goes with
// it), and what the installer and updater rely on.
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

	mu       sync.Mutex
	settings settings.Settings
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
	return &App{
		DB:           database,
		SettingsPath: settingsPath,
		Hotkeys:      hotkeys,
		Updater:      updater,
		settings:     loaded,
	}, nil
}

// Close releases the database.
func (a *App) Close() error {
	if a.DB != nil {
		return a.DB.Close()
	}
	return nil
}

// Settings is the settings as last loaded or saved.
func (a *App) Settings() settings.Settings {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.settings
}
