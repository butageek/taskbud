// Package hotkey translates global-shortcut accelerators between the two
// syntaxes Taskbud has stored.
//
// Releases up to 0.10 (Tauri) recorded accelerators in the Tauri syntax, built
// from KeyboardEvent.code names: `Alt+Q`, `Ctrl+ArrowUp`, `Ctrl+Equal`,
// `Super+NumpadAdd`, `Ctrl+MediaTrackNext`. mygo's GlobalShortcut parses
// Electron-style accelerators instead: `Up`, `=`, `NumAdd`, `MediaNextTrack`.
// Normalize turns what a settings.json may hold into what this build can
// register, so a saved hotkey keeps working across the upgrade; what the
// settings dialog records from now on is already mygo's syntax.
package hotkey

import (
	"fmt"
	"strings"
)

// Error says why an accelerator cannot be registered.
type Error string

func (e Error) Error() string { return string(e) }

// modifiers maps every modifier spelling the Tauri syntax and the recorder
// used to mygo's. CmdOrCtrl is Control outside macOS, which is every build.
var modifiers = map[string]string{
	"option": "Alt", "alt": "Alt", "altgr": "Alt",
	"control": "Ctrl", "ctrl": "Ctrl",
	"command": "Super", "cmd": "Super", "super": "Super", "meta": "Super", "win": "Super",
	"shift":            "Shift",
	"commandorcontrol": "CmdOrCtrl", "cmdorctrl": "CmdOrCtrl",
	"cmdorcontrol": "CmdOrCtrl", "commandorctrl": "CmdOrCtrl",
}

// order is the canonical order of modifiers in a stored accelerator, the
// order the settings dialog records them in (hotkey.ts's modifiersOf).
var order = []string{"Ctrl", "CmdOrCtrl", "Alt", "Shift", "Super"}

// keys maps the key names a Tauri-syntax accelerator could hold to the names
// mygo parses: the KeyboardEvent.code spellings of the former recorder, the
// aliases both syntaxes accept, and mygo's own names. mygo's key set is the
// documented accelerator list (docs/menus.md "Accelerators") and, on Windows,
// the virtual keys internal/windows/menu.go maps.
var keys = map[string]string{
	// Arrows.
	"arrowup": "Up", "arrowdown": "Down", "arrowleft": "Left", "arrowright": "Right",
	"up": "Up", "down": "Down", "left": "Left", "right": "Right",
	// Punctuation, by code name and by character.
	"backquote": "`", "minus": "-", "equal": "=", "bracketleft": "[", "bracketright": "]", "backslash": "\\",
	"semicolon": ";", "quote": "'", "comma": ",", "period": ".", "slash": "/", "plus": "Plus",
	"`": "`", "-": "-", "=": "=", "[": "[", "]": "]", "\\": "\\", ";": ";", "'": "'", ",": ",", ".": ".", "/": "/",
	// Numeric keypad.
	"numpad0": "Num0", "numpad1": "Num1", "numpad2": "Num2", "numpad3": "Num3", "numpad4": "Num4",
	"numpad5": "Num5", "numpad6": "Num6", "numpad7": "Num7", "numpad8": "Num8", "numpad9": "Num9",
	"numpaddecimal": "NumDec", "numpadadd": "NumAdd", "numpadsubtract": "NumSub",
	"numpadmultiply": "NumMult", "numpaddivide": "NumDiv", "numpadenter": "Enter",
	"num0": "Num0", "num1": "Num1", "num2": "Num2", "num3": "Num3", "num4": "Num4",
	"num5": "Num5", "num6": "Num6", "num7": "Num7", "num8": "Num8", "num9": "Num9",
	"numdec": "NumDec", "numadd": "NumAdd", "numsub": "NumSub", "nummult": "NumMult", "numdiv": "NumDiv",
	// Media and volume.
	"mediaplaypause": "MediaPlayPause", "mediastop": "MediaStop",
	"mediatracknext": "MediaNextTrack", "mediatrackprevious": "MediaPreviousTrack",
	"medianexttrack": "MediaNextTrack", "mediaprevioustrack": "MediaPreviousTrack",
	"audiovolumeup": "VolumeUp", "audiovolumedown": "VolumeDown", "audiovolumemute": "VolumeMute",
	"volumeup": "VolumeUp", "volumedown": "VolumeDown", "volumemute": "VolumeMute",
	// Editing and navigation keys.
	"space": "Space", "tab": "Tab", "backspace": "Backspace",
	"delete": "Delete", "del": "Delete", "insert": "Insert", "ins": "Insert",
	"return": "Enter", "enter": "Enter", "escape": "Escape", "esc": "Escape",
	"home": "Home", "end": "End", "pageup": "PageUp", "pagedown": "PageDown",
	"capslock": "CapsLock", "numlock": "NumLock", "scrolllock": "ScrollLock", "printscreen": "PrintScreen",
}

// Normalize translates accelerator into the syntax mygo.GlobalShortcut
// parses, with its modifiers in canonical order, or reports why it cannot be
// registered. An accelerator the former Tauri syntax could hold but mygo
// cannot register (Pause, NumpadEqual, IntlBackslash…) is an error: the
// settings dialog asks for another key rather than the hotkey silently
// failing to register.
func Normalize(accel string) (string, error) {
	parts, err := split(accel)
	if err != nil {
		return "", err
	}
	held := map[string]bool{}
	var key string
	for i, raw := range parts {
		token := strings.ToLower(strings.TrimSpace(raw))
		if token == "" {
			return "", Error(fmt.Sprintf("%q: empty part", accel))
		}
		if i == len(parts)-1 {
			// The last token is the main key — even when it is a modifier's name.
			key = token
			break
		}
		mod, ok := modifiers[token]
		if !ok {
			if isKey(token) {
				return "", Error(fmt.Sprintf("%q: %q is a key, not a modifier", accel, raw))
			}
			return "", Error(fmt.Sprintf("%q: unknown modifier %q", accel, raw))
		}
		if held[mod] {
			return "", Error(fmt.Sprintf("%q: %s twice", accel, mod))
		}
		held[mod] = true
	}
	main, err := keyName(key, accel)
	if err != nil {
		return "", err
	}
	var out []string
	for _, mod := range order {
		if held[mod] {
			out = append(out, mod)
		}
	}
	return strings.Join(append(out, main), "+"), nil
}

// split cuts an accelerator on `+`, letting a trailing `+` or `++` name the
// Plus key, as both syntaxes write it.
func split(accel string) ([]string, error) {
	accel = strings.TrimSpace(accel)
	if accel == "" {
		return nil, Error("the shortcut is empty")
	}
	parts := strings.Split(accel, "+")
	switch {
	case strings.HasSuffix(accel, "++"):
		parts = append(parts[:len(parts)-2], "Plus")
	case accel == "+":
		parts = []string{"Plus"}
	}
	return parts, nil
}

// isKey reports whether token names a key (so a misplaced one gets a clearer
// message than "unknown modifier").
func isKey(token string) bool {
	_, err := keyName(token, token)
	return err == nil
}

// keyName maps a key token to mygo's spelling.
func keyName(token, accel string) (string, error) {
	if name, ok := keys[token]; ok {
		return name, nil
	}
	// KeyA…KeyZ and Digit0…Digit9, the code names of letters and digits.
	if len(token) == 4 && strings.HasPrefix(token, "key") && token[3] >= 'a' && token[3] <= 'z' {
		return strings.ToUpper(token[3:]), nil
	}
	if len(token) == 6 && strings.HasPrefix(token, "digit") && token[5] >= '0' && token[5] <= '9' {
		return token[5:], nil
	}
	// F1…F24.
	if len(token) >= 2 && token[0] == 'f' && strings.IndexFunc(token[1:], func(r rune) bool { return r < '0' || r > '9' }) == -1 {
		if n := atoi(token[1:]); n >= 1 && n <= 24 && fmt.Sprint(n) == token[1:] {
			return "F" + fmt.Sprint(n), nil
		}
	}
	// A single character: a letter, a digit or a sign mygo maps to a key.
	if len(token) == 1 {
		c := token[0]
		switch {
		case c >= 'a' && c <= 'z':
			return strings.ToUpper(token), nil
		case c >= '0' && c <= '9':
			return token, nil
		case strings.IndexByte("-,=[]\\;',./`", c) >= 0:
			return token, nil
		}
		return "", Error(fmt.Sprintf("%q: %q is not a key mygo can register", accel, token))
	}
	if token == "+" {
		return "Plus", nil
	}
	return "", Error(fmt.Sprintf("%q: unknown key %q", accel, token))
}

func atoi(s string) int {
	n := 0
	for i := 0; i < len(s); i++ {
		n = n*10 + int(s[i]-'0')
	}
	return n
}
