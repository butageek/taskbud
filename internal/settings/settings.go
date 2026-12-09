// Package settings holds the non-secret app settings, persisted as pretty JSON
// in the app data directory. API keys never live here — see internal/secret.
//
// It is a 1:1 port of the former Rust `core/src/settings.rs`.
package settings

import (
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"

	"github.com/butageek/taskbud/internal/llm"
)

// Settings is everything the user configured, minus secrets.
type Settings struct {
	LLM llm.Config `json:"llm"`
	// Theme is `system`, `light` or `dark`.
	Theme string `json:"theme"`
	// Hotkey is the global quick-capture accelerator (mygo syntax, e.g. `Alt+Q`).
	Hotkey string `json:"hotkey"`
	// CloseToTray hides the main window to the tray instead of quitting on close.
	CloseToTray bool `json:"closeToTray"`
}

// Themes are the values Theme takes.
var Themes = []string{"system", "light", "dark"}

// Default is a fresh install's settings.
func Default() Settings {
	return Settings{LLM: llm.DefaultConfig(), Theme: "system", Hotkey: "Alt+Q", CloseToTray: true}
}

// Load reads the settings at path. A missing file is the default; a corrupt
// one is the default too, with a warning — a settings file must never keep
// the app from starting.
func Load(path string) (Settings, error) {
	s := Default()
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return s, nil
		}
		return s, err
	}
	// Decoding into the defaults fills in what an older file lacks, field by
	// field, as the Rust original's `#[serde(default)]` did.
	if err := json.Unmarshal(data, &s); err != nil {
		log.Printf("settings file corrupt (%v); using defaults", err)
		return Default(), nil
	}
	return s, nil
}

// Save writes the settings to path atomically: a temporary file beside it,
// renamed over it, so a crash never leaves a half-written file.
func (s Settings) Save(path string) error {
	if dir := filepath.Dir(path); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	data, err := marshalPretty(s)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("replacing %s: %w", path, err)
	}
	return nil
}

// marshalPretty is Save's encoding, for the tests.
func marshalPretty(s Settings) ([]byte, error) { return json.Marshal(s, jsontext.WithIndent("  ")) }

// ValidTheme reports whether s names a theme.
func ValidTheme(s string) bool {
	for _, t := range Themes {
		if t == s {
			return true
		}
	}
	return false
}
