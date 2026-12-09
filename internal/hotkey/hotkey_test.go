package hotkey

import (
	"errors"
	"reflect"
	"testing"
)

func TestNormalizeKeepsWhatWasAlreadyMygoSyntax(t *testing.T) {
	// Modifiers, letters, digits, F-keys and Space need no translation:
	// these are the defaults and the common choices.
	for _, same := range []string{"Alt+Q", "Ctrl+Shift+Space", "Super+K", "Ctrl+F12", "CmdOrCtrl+Alt+Delete", "Ctrl+Num5", "Ctrl+MediaPlayPause", "Ctrl+Up", "Q"} {
		if got, err := Normalize(same); err != nil || got != same {
			t.Errorf("Normalize(%q) = %q, %v", same, got, err)
		}
	}
}

func TestNormalizeTranslatesTheTauriSyntax(t *testing.T) {
	// The spellings Taskbud's first releases recorded, and what they become.
	for _, c := range []struct{ in, want string }{
		{"Alt+Q", "Alt+Q"},
		{"Ctrl+ArrowUp", "Ctrl+Up"},
		{"Ctrl+Shift+ArrowDown", "Ctrl+Shift+Down"},
		{"Ctrl+Equal", "Ctrl+="},
		{"Control+Shift+Equal", "Ctrl+Shift+="},
		{"Ctrl+Minus", "Ctrl+-"},
		{"Ctrl+Backquote", "Ctrl+`"},
		{"Ctrl+Slash", "Ctrl+/"},
		{"Ctrl+Numpad5", "Ctrl+Num5"},
		{"Super+NumpadAdd", "Super+NumAdd"},
		{"Super+NumpadSubtract", "Super+NumSub"},
		{"Ctrl+NumpadDecimal", "Ctrl+NumDec"},
		{"Ctrl+MediaTrackNext", "Ctrl+MediaNextTrack"},
		{"Ctrl+MediaTrackPrevious", "Ctrl+MediaPreviousTrack"},
		{"Ctrl+AudioVolumeUp", "Ctrl+VolumeUp"},
		{"Ctrl+AudioVolumeMute", "Ctrl+VolumeMute"},
		{"Alt+Super+K", "Alt+Super+K"},
		{"Super+Alt+K", "Alt+Super+K"}, // canonical modifier order
		{"alt+q", "Alt+Q"},             // hand-written values are tolerated
		{" CmdOrControl + k ", "CmdOrCtrl+K"},
		{"Win+Numpad0", "Super+Num0"},
		{"Ctrl+Return", "Ctrl+Enter"},
		{"Ctrl+NumpadEnter", "Ctrl+Enter"},
		{"Ctrl+Plus", "Ctrl+Plus"},
		{"Ctrl++", "Ctrl+Plus"},
		{"Meta+BracketLeft", "Super+["},
		{"Ctrl+Digit1", "Ctrl+1"},
		{"Ctrl+KeyQ", "Ctrl+Q"},
		{"Ctrl+Shift+1", "Ctrl+Shift+1"},
		{"Ctrl+Esc", "Ctrl+Escape"},
		{"Super+f5", "Super+F5"},
	} {
		if got, err := Normalize(c.in); err != nil || got != c.want {
			t.Errorf("Normalize(%q) = %q, %v; want %q", c.in, got, err, c.want)
		}
	}
}

func TestNormalizeRejectsWhatMygoCannotRegister(t *testing.T) {
	// The former recorder accepted these; mygo has no such key, so the
	// settings dialog must ask for another one.
	for _, bad := range []string{
		"", "   ", "Ctrl+Pause", "Ctrl+NumpadEqual", "Ctrl+IntlBackslash", "Ctrl+", "Ctrl", "Ctrl++Q",
		"Ctrl+Ctrl+Q", "Ctrl+Control+Q", "Foo+Q", "Q+Ctrl", "Ctrl+!", "Ctrl+é", "Ctrl+F0", "Ctrl+F25", "Ctrl+F01", "Ctrl+ ",
	} {
		if got, err := Normalize(bad); err == nil {
			t.Errorf("Normalize(%q) = %q, should fail", bad, got)
		} else {
			var e Error
			if !errors.As(err, &e) {
				t.Errorf("Normalize(%q): error type %T", bad, err)
			}
		}
	}
	if _, err := Normalize("Ctrl+Pause"); err.Error() != `"Ctrl+Pause": unknown key "pause"` {
		t.Errorf("error = %v", err)
	}
	if _, err := Normalize("Q+Ctrl"); err.Error() != `"Q+Ctrl": "Q" is a key, not a modifier` {
		t.Errorf("error = %v", err)
	}
	if _, err := Normalize("Foo+Q"); err.Error() != `"Foo+Q": unknown modifier "Foo"` {
		t.Errorf("error = %v", err)
	}
	if _, err := Normalize("Q+Alt"); err.Error() != `"Q+Alt": "Q" is a key, not a modifier` {
		t.Errorf("error = %v", err)
	}
	if _, err := Normalize("Ctrl+Ctrl+Q"); err.Error() != `"Ctrl+Ctrl+Q": Ctrl twice` {
		t.Errorf("error = %v", err)
	}
	if _, err := Normalize(""); err.Error() != "the shortcut is empty" {
		t.Errorf("error = %v", err)
	}
	if !reflect.DeepEqual([]string{"Ctrl", "Shift", "Up"}, split3("Ctrl+Shift+Up")) {
		t.Fatal("sanity")
	}
}

func split3(s string) []string {
	parts, err := split(s)
	if err != nil {
		return nil
	}
	return parts
}

// Every normalized accelerator must be one mygo parses: the test doubles as
// the list of the names keyName may produce.
func TestNormalizedOutputIsWithinMygosKeySet(t *testing.T) {
	for name := range keys {
		if name == "plus" || len(name) > 1 && name[0] == '`' {
			continue
		}
		got, err := Normalize("Ctrl+" + name)
		if err != nil {
			t.Errorf("Ctrl+%s: %v", name, err)
			continue
		}
		if want := keys[name]; got != "Ctrl+"+"X" && !endsWith(got, want) {
			t.Errorf("Ctrl+%s = %q, want it to end with %q", name, got, want)
		}
	}
}

func endsWith(s, suffix string) bool {
	return len(s) >= len(suffix) && s[len(s)-len(suffix):] == suffix
}
