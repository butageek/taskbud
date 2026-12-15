import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiPrefs } from "./ui.ts";
import { normalizePrefs } from "./ui.ts";

test("an unsupported saved view falls back to List, preserving other preferences", () => {
  const legacy = JSON.parse(
    `{"view":"unsupported-view","filter":"today","showCompleted":false,"unknownPreference":"month","collapsed":{"a":true},"theme":"dark","sidebarCollapsed":true,"showSubtasksOnBoard":true}`,
  ) as Partial<UiPrefs>;
  assert.deepEqual(normalizePrefs(legacy), {
    view: "list",
    filter: "today",
    showCompleted: false,
    collapsed: { a: true },
    theme: "dark",
    sidebarCollapsed: true,
    showSubtasksOnBoard: true,
  });
});

test("List and Board survive normalization; anything else becomes List", () => {
  assert.equal(normalizePrefs(JSON.parse(`{"view":"board"}`) as Partial<UiPrefs>).view, "board");
  assert.equal(normalizePrefs(JSON.parse(`{"view":"list"}`) as Partial<UiPrefs>).view, "list");
  assert.equal(normalizePrefs(JSON.parse(`{"view":"banana"}`) as Partial<UiPrefs>).view, "list");
  const defaults = normalizePrefs({});
  assert.equal(defaults.view, "list");
  assert.deepEqual(defaults.collapsed, {});
});
