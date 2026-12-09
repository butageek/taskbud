package settings

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/butageek/taskbud/internal/llm"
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
  "llm": {
    "provider": "openai",
    "label": "OpenAI",
    "baseUrl": "https://api.openai.com/v1",
    "model": "gpt-4o-mini"
  },
  "theme": "system",
  "hotkey": "Alt+Q",
  "closeToTray": true
}`
	if string(data) != want {
		t.Fatalf("pretty JSON =\n%s\nwant\n%s", data, want)
	}
	// A file from an older release that lacks a field keeps that field's default.
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, []byte(`{"llm":{"provider":"anthropic","label":"Anthropic","baseUrl":"https://api.anthropic.com/v1","model":"claude-sonnet-4-5"},"theme":"light","hotkey":"Ctrl+Shift+Space","futureField":true}`), 0o644); err != nil {
		t.Fatal(err)
	}
	loaded, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Theme != "light" || loaded.Hotkey != "Ctrl+Shift+Space" || !loaded.CloseToTray {
		t.Errorf("older file = %+v", loaded)
	}
	if loaded.LLM != (llm.Config{Provider: "anthropic", Label: "Anthropic", BaseURL: "https://api.anthropic.com/v1", Model: "claude-sonnet-4-5"}) {
		t.Errorf("llm = %+v", loaded.LLM)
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
