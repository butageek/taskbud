import type { ReactNode } from "react";
import { hotkeyParts } from "../lib/hotkey";
import { useUi } from "../store/ui";
import { Dialog, DialogBody, DialogContent, DialogHeader } from "./ui/dialog";
import { Kbd } from "./ui/kbd";

const SHORTCUTS: { keys: string[]; label: string; group: string }[] = [
  { group: "Anywhere", keys: ["Alt", "Q"], label: "Quick capture (global hotkey)" },
  { group: "Anywhere", keys: ["Ctrl", "K"], label: "Search & command palette" },
  { group: "Anywhere", keys: ["Ctrl", "N"], label: "Quick capture" },
  { group: "Anywhere", keys: ["Ctrl", "1"], label: "List view" },
  { group: "Anywhere", keys: ["Ctrl", "2"], label: "Board view" },
  { group: "Anywhere", keys: ["Ctrl", "3"], label: "Timeline view" },
  { group: "Anywhere", keys: ["Ctrl", "B"], label: "Toggle sidebar" },
  { group: "Anywhere", keys: ["Ctrl", ","], label: "Settings" },
  { group: "Anywhere", keys: ["Ctrl", "/"], label: "This help" },
  { group: "List view", keys: ["↑", "↓"], label: "Move between tasks" },
  { group: "List view", keys: ["Enter"], label: "New task below" },
  { group: "List view", keys: ["Shift", "Enter"], label: "New subtask" },
  { group: "List view", keys: ["Tab"], label: "Indent (make subtask of the task above)" },
  { group: "List view", keys: ["Shift", "Tab"], label: "Outdent" },
  { group: "List view", keys: ["←", "→"], label: "Collapse / expand, or jump to parent" },
  { group: "List view", keys: ["Space"], label: "Toggle complete" },
  { group: "List view", keys: ["Shift", "click"], label: "Cycle status on the checkbox" },
  { group: "List view", keys: ["drag"], label: "Move a task; drag right/left to indent/outdent" },
  { group: "List view", keys: ["right-click"], label: "Task actions: add, indent, duplicate, delete" },
  { group: "List view", keys: ["A–Z"], label: "Start typing to rename" },
  { group: "List view", keys: ["Backspace"], label: "Delete task" },
  { group: "Editing", keys: ["Enter"], label: "Save and add the next task" },
  { group: "Editing", keys: ["Shift", "Enter"], label: "Line break inside a title" },
  { group: "Editing", keys: ["Esc"], label: "Stop editing" },
  { group: "Timeline", keys: ["drag"], label: "Move a bar; drag its ends to resize" },
];

export function HelpDialog() {
  const open = useUi((s) => s.helpOpen);
  const hotkey = useUi((s) => s.hotkey);
  const keys = hotkeyParts(hotkey);
  const shortcuts = SHORTCUTS.map((s) =>
    s.label === "Quick capture (global hotkey)" && keys.length ? { ...s, keys } : s,
  );
  const groups = Array.from(new Set(shortcuts.map((s) => s.group)));
  return (
    <Dialog open={open} onOpenChange={(o) => useUi.setState({ helpOpen: o })}>
      <DialogContent className="max-w-md">
        <DialogHeader
          title="Keyboard shortcuts"
          description="Taskbud is built to be driven from the keyboard."
        />
        <DialogBody className="max-h-[64vh] overflow-y-auto pb-2">
          {groups.map((g) => (
            <section key={g} className="mb-4">
              <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted">{g}</h3>
              <dl className="space-y-1">
                {shortcuts
                  .filter((s) => s.group === g)
                  .map((s) => (
                    <div
                      key={s.label}
                      className="flex items-center justify-between gap-4 rounded-md px-1 py-0.5 hover:bg-hover"
                    >
                      <dt className="text-[13px] text-ink">{s.label}</dt>
                      <dd className="flex items-center gap-1">
                        <Keys keys={s.keys} />
                      </dd>
                    </div>
                  ))}
              </dl>
            </section>
          ))}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function Keys({ keys }: { keys: string[] }): ReactNode {
  return (
    <>
      {keys.map((k, i) => (
        <span key={k} className="flex items-center gap-1">
          {i > 0 ? <span className="text-faint">+</span> : null}
          <Kbd>{k}</Kbd>
        </span>
      ))}
    </>
  );
}
