import assert from "node:assert/strict";
import { test } from "node:test";
import { captureAccelerator, hotkeyParts, type KeyStroke, modifiersOf } from "./hotkey.ts";

// A KeyStroke missing only the fields a test cares about.
const stroke = (code: string, mods: Partial<KeyStroke> = {}): KeyStroke => ({
  key: "",
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

test("records modifier combinations in canonical order", () => {
  const r = captureAccelerator(stroke("KeyQ", { key: "q", altKey: true }));
  assert.deepEqual(r, { kind: "captured", held: ["Alt"], accelerator: "Alt+Q" });

  const space = captureAccelerator(stroke("Space", { ctrlKey: true, shiftKey: true }));
  assert.equal(space.kind, "captured");
  assert.equal(space.kind === "captured" && space.accelerator, "Ctrl+Shift+Space");

  const win = captureAccelerator(stroke("KeyK", { key: "k", metaKey: true, altKey: true }));
  assert.equal(win.kind === "captured" && win.accelerator, "Alt+Super+K");
});

test("modifier presses are pending, not shortcuts", () => {
  assert.deepEqual(captureAccelerator(stroke("ControlLeft", { ctrlKey: true })), {
    kind: "pending",
    held: ["Ctrl"],
  });
  assert.deepEqual(captureAccelerator(stroke("ShiftLeft", { shiftKey: true })), {
    kind: "pending",
    held: ["Shift"],
  });
});

test("refuses bare and shift-only keys", () => {
  const bare = captureAccelerator(stroke("KeyQ", { key: "q" }));
  assert.equal(bare.kind, "rejected");
  assert.match(bare.kind === "rejected" ? bare.message : "", /Ctrl, Alt or Win/);

  const shifted = captureAccelerator(stroke("KeyQ", { key: "Q", shiftKey: true }));
  assert.equal(shifted.kind, "rejected");
});

test("refuses keys mygo cannot register", () => {
  // The old recorder accepted these for Tauri; mygo has no virtual key for them.
  for (const code of ["IntlBackslash", "Pause", "NumpadEqual", "ContextMenu", "Lang1"]) {
    assert.equal(captureAccelerator(stroke(code, { ctrlKey: true })).kind, "rejected", code);
  }
});

test("Shift+digit keeps the digit instead of the symbol", () => {
  const r = captureAccelerator(stroke("Digit1", { ctrlKey: true, shiftKey: true }));
  assert.equal(r.kind === "captured" && r.accelerator, "Ctrl+Shift+1");
});

test("letters follow the layout character, not the physical position", () => {
  // AZERTY: the key labelled A sits on the QWERTY Q position.
  const r = captureAccelerator(stroke("KeyQ", { key: "a", ctrlKey: true }));
  assert.equal(r.kind === "captured" && r.accelerator, "Ctrl+A");
});

test("function, numpad, punctuation and media keys use mygo's spelling", () => {
  const cases: [string, string][] = [
    ["F12", "Ctrl+F12"],
    ["F24", "Ctrl+F24"],
    ["Numpad5", "Ctrl+Num5"],
    ["NumpadAdd", "Ctrl+NumAdd"],
    ["NumpadSubtract", "Ctrl+NumSub"],
    ["NumpadMultiply", "Ctrl+NumMult"],
    ["NumpadDivide", "Ctrl+NumDiv"],
    ["NumpadDecimal", "Ctrl+NumDec"],
    ["NumpadEnter", "Ctrl+Enter"],
    ["Equal", "Ctrl+="],
    ["Minus", "Ctrl+-"],
    ["Comma", "Ctrl+,"],
    ["Backquote", "Ctrl+`"],
    ["Backslash", "Ctrl+\\"],
    ["ArrowUp", "Ctrl+Up"],
    ["ArrowLeft", "Ctrl+Left"],
    ["PageDown", "Ctrl+PageDown"],
    ["MediaPlayPause", "Ctrl+MediaPlayPause"],
    ["MediaTrackNext", "Ctrl+MediaNextTrack"],
    ["MediaTrackPrevious", "Ctrl+MediaPreviousTrack"],
    ["AudioVolumeUp", "Ctrl+VolumeUp"],
    ["AudioVolumeMute", "Ctrl+VolumeMute"],
    ["PrintScreen", "Ctrl+PrintScreen"],
    ["CapsLock", "Ctrl+CapsLock"],
  ];
  for (const [code, accelerator] of cases) {
    const r = captureAccelerator(stroke(code, { ctrlKey: true }));
    assert.equal(r.kind === "captured" && r.accelerator, accelerator, code);
  }
});

test("modifiersOf describes what is held", () => {
  assert.deepEqual(modifiersOf(stroke("KeyA", { ctrlKey: true, shiftKey: true })), ["Ctrl", "Shift"]);
  assert.deepEqual(modifiersOf(stroke("KeyA")), []);
});

test("hotkeyParts renders the stored accelerator as key chips", () => {
  assert.deepEqual(hotkeyParts("Alt+Q"), ["Alt", "Q"]);
  assert.deepEqual(hotkeyParts("Ctrl+Shift+Space"), ["Ctrl", "Shift", "Space"]);
  assert.deepEqual(hotkeyParts("Control+Shift+Equal"), ["Ctrl", "Shift", "="]);
  assert.deepEqual(hotkeyParts("Ctrl+Shift+="), ["Ctrl", "Shift", "="]);
  assert.deepEqual(hotkeyParts("CmdOrControl+K"), ["Ctrl", "K"]);
  assert.deepEqual(hotkeyParts("Super+NumpadAdd"), ["Win", "Num +"]);
  assert.deepEqual(hotkeyParts("Super+NumAdd"), ["Win", "Num +"]);
  assert.deepEqual(hotkeyParts("Ctrl+Numpad5"), ["Ctrl", "Num 5"]);
  assert.deepEqual(hotkeyParts("Ctrl+Num5"), ["Ctrl", "Num 5"]);
  // The spellings releases up to 0.10 stored, shown as mygo writes them.
  assert.deepEqual(hotkeyParts("Ctrl+ArrowUp"), ["Ctrl", "↑"]);
  assert.deepEqual(hotkeyParts("Ctrl+Up"), ["Ctrl", "↑"]);
  assert.deepEqual(hotkeyParts("Ctrl+MediaTrackNext"), ["Ctrl", "MediaNextTrack"]);
  assert.deepEqual(hotkeyParts("Ctrl+VolumeUp"), ["Ctrl", "VolumeUp"]);
  assert.deepEqual(hotkeyParts("alt+q"), ["Alt", "Q"], "hand-written values are tolerated");
  assert.deepEqual(hotkeyParts(""), []);
});
