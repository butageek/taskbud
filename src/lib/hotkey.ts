/**
 * Global-hotkey accelerators in the syntax `tauri-plugin-global-shortcut`
 * parses (`Ctrl+Shift+Space`). The settings dialog records them from a
 * KeyboardEvent instead of asking people to spell the syntax by hand.
 */

/** The parts of a KeyboardEvent the capture needs (kept plain for tests). */
export interface KeyStroke {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export type CaptureResult =
  /** Only modifiers so far; keep recording. */
  | { kind: "pending"; held: string[] }
  /** A usable combination was pressed. */
  | { kind: "captured"; held: string[]; accelerator: string }
  /** The combination cannot be registered; `held` is still shown. */
  | { kind: "rejected"; held: string[]; message: string };

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "ShiftLeft",
  "ShiftRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
]);

/**
 * Non-character keys the plugin's parser knows, keyed by `KeyboardEvent.code`.
 * Letters and digits are derived in `acceleratorKey`; anything missing here
 * (like `IntlBackslash`) is rejected rather than sent to the backend to fail.
 */
const NAMED_KEYS = new Set([
  "Backquote",
  "Minus",
  "Equal",
  "BracketLeft",
  "BracketRight",
  "Backslash",
  "Semicolon",
  "Quote",
  "Comma",
  "Period",
  "Slash",
  "Space",
  "Tab",
  "Enter",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "CapsLock",
  "PrintScreen",
  "ScrollLock",
  "Pause",
  "NumpadAdd",
  "NumpadSubtract",
  "NumpadMultiply",
  "NumpadDivide",
  "NumpadDecimal",
  "NumpadEnter",
  "NumpadEqual",
  "MediaPlayPause",
  "MediaTrackNext",
  "MediaTrackPrevious",
  "MediaStop",
  "AudioVolumeUp",
  "AudioVolumeDown",
  "AudioVolumeMute",
]);

/** Canonical modifier order for the accelerator string. */
export function modifiersOf(e: KeyStroke): string[] {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Super");
  return mods;
}

/**
 * The main key of the stroke as the plugin names it, or `null` when this
 * keydown is only a modifier or a key the parser does not know.
 *
 * Letters follow the layout's character: Windows virtual-key accelerators are
 * layout-aware, so on AZERTY the key labelled A must record as `A`, not as the
 * physical `KeyQ` position. Digits and punctuation follow `code` so Shift+1
 * records `Shift+1` instead of `!`.
 */
function acceleratorKey(e: KeyStroke): string | null {
  if (/^Key[A-Z]$/.test(e.code) && /^[a-zA-Z]$/.test(e.key)) return e.key.toUpperCase();
  if (/^Digit[0-9]$/.test(e.code)) return e.code.slice(5);
  if (/^Numpad[0-9]$/.test(e.code)) return e.code;
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(e.code)) return e.code;
  return NAMED_KEYS.has(e.code) ? e.code : null;
}

export function captureAccelerator(e: KeyStroke): CaptureResult {
  const held = modifiersOf(e);
  const key = acceleratorKey(e);
  if (key === null) {
    if (MODIFIER_CODES.has(e.code)) return { kind: "pending", held };
    return {
      kind: "rejected",
      held,
      message: "That key can't be a global shortcut. Try a letter, number or F-key.",
    };
  }
  // A global shortcut without Ctrl/Alt/Win would fire while the user types in
  // any app, so Shift alone does not count.
  if (!e.ctrlKey && !e.altKey && !e.metaKey) {
    return {
      kind: "rejected",
      held,
      message: "Add Ctrl, Alt or Win — a bare key would fire while you type.",
    };
  }
  return { kind: "captured", held, accelerator: [...held, key].join("+") };
}

/** Display spellings for accelerator tokens; everything else is shown as-is. */
const DISPLAY: Record<string, string> = {
  Control: "Ctrl",
  Ctrl: "Ctrl",
  CommandOrControl: "Ctrl",
  CommandOrCtrl: "Ctrl",
  CmdOrControl: "Ctrl",
  CmdOrCtrl: "Ctrl",
  Option: "Alt",
  Alt: "Alt",
  Shift: "Shift",
  Command: "Win",
  Cmd: "Win",
  Super: "Win",
  Meta: "Win",
  Equal: "=",
  Minus: "-",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Backspace: "⌫",
  Delete: "Del",
  Insert: "Ins",
  Escape: "Esc",
  NumpadAdd: "Num +",
  NumpadSubtract: "Num −",
  NumpadMultiply: "Num *",
  NumpadDivide: "Num /",
  NumpadDecimal: "Num .",
  NumpadEnter: "Num Enter",
};

const DISPLAY_LOWER = new Map(Object.entries(DISPLAY).map(([k, v]) => [k.toLowerCase(), v]));

/** `Alt+Q` → `["Alt", "Q"]`; also tolerates hand-written spellings. */
export function hotkeyParts(value: string): string[] {
  return value
    .split("+")
    .map((token) => token.trim())
    .filter(Boolean)
    .map((token) => {
      const display = DISPLAY_LOWER.get(token.toLowerCase());
      if (display) return display;
      if (/^Key[A-Z]$/.test(token)) return token.slice(3);
      if (/^Digit[0-9]$/.test(token)) return token.slice(5);
      if (/^Numpad[0-9]$/.test(token)) return `Num ${token.slice(6)}`;
      return token.length === 1 ? token.toUpperCase() : token;
    });
}
