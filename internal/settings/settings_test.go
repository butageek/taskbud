package settings

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSettingsRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	s := Default()
	s.Theme = "dark"
	if err := s.Save(path); err != nil {
		t.Fatal(err)
	}
	loaded, err := Load(path)
	if err != nil || loaded != s {
		t.Fatalf("loaded = %+v, %v", loaded, err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if loaded, err := Load(path); err != nil || loaded != Default() {
		t.Fatalf("a missing file is the default: %+v, %v", loaded, err)
	}
	// Saving creates the directory.
	nested := filepath.Join(dir, "a", "b", "settings.json")
	if err := s.Save(nested); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(nested); err != nil {
		t.Fatal(err)
	}
	// The temporary file is gone after the rename.
	entries, _ := os.ReadDir(filepath.Dir(nested))
	if len(entries) != 1 || entries[0].Name() != "settings.json" {
		t.Fatalf("directory holds %v", entries)
	}
}

func TestSettingsFileShape(t *testing.T) {
	data, err := marshalPretty(Default())
	if err != nil {
		t.Fatal(err)
	}
	want := `{
  "theme": "system",
  "hotkey": "Alt+Q",
  "closeToTray": true
}`
	if string(data) != want {
		t.Fatalf("pretty JSON =\n%s\nwant\n%s", data, want)
	}
	// A file from an older release that lacks a field keeps that field's default.
	// A file that still carries settings this build no longer has loads the
	// same way: the unknown field is ignored and the rest survives.
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, []byte(`{"unknownSettings":{"name":"example","value":"example"},"theme":"light","hotkey":"Ctrl+Shift+Space","futureField":true}`), 0o644); err != nil {
		t.Fatal(err)
	}
	loaded, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Theme != "light" || loaded.Hotkey != "Ctrl+Shift+Space" || !loaded.CloseToTray {
		t.Errorf("older file = %+v", loaded)
	}
	// A corrupt file is the default, never a startup failure.
	for _, corrupt := range []string{`{`, `{"theme": 5}`, `[]`, `{"theme":"dark","theme":"light"}`, `nonsense`} {
		if err := os.WriteFile(path, []byte(corrupt), 0o644); err != nil {
			t.Fatal(err)
		}
		loaded, err := Load(path)
		if err != nil || loaded != Default() {
			t.Errorf("%q: loaded = %+v, %v", corrupt, loaded, err)
		}
	}
}

func TestValidTheme(t *testing.T) {
	for _, ok := range Themes {
		if !ValidTheme(ok) {
			t.Errorf("%q should be valid", ok)
		}
	}
	if ValidTheme("Dark") || ValidTheme("") {
		t.Error("only the three spellings are valid")
	}
	if !strings.HasSuffix(Default().Hotkey, "Q") {
		t.Error("the default hotkey is Alt+Q")
	}
}
