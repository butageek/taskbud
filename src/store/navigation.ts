import type { ViewId } from "../lib/types";
import { matchesFilter } from "./selectors";
import { useTasks } from "./tasks";
import { useUi } from "./ui";

/** Expand ancestors, make sure the task is visible, select it and scroll to it. */
export function revealTask(id: string, opts: { view?: ViewId } = {}): void {
  const { byId } = useTasks.getState();
  const ui = useUi.getState();
  const ancestors: string[] = [];
  let cur = byId[id]?.parentId;
  while (cur) {
    ancestors.push(cur);
    cur = byId[cur]?.parentId;
  }
  const collapsed = { ...ui.collapsed };
  for (const a of ancestors) collapsed[a] = false;
  const patch: Partial<typeof ui> = { collapsed, view: opts.view ?? ui.view };
  const task = byId[id];
  if (task && !matchesFilter(task, ui.filter, ui.showCompleted)) {
    patch.filter = "all";
    if (task.status === "done" && !ui.showCompleted) patch.showCompleted = true;
  }
  if (opts.view && opts.view !== "timeline" && opts.view !== "list") {
    // board/timeline don't support per-row scroll reveals; just switch view
    ui.setPrefs({ view: opts.view });
    ui.select(id);
    return;
  }
  ui.setPrefs({ ...patch, view: opts.view ?? ui.view } as never);
  ui.select(id);
  ui.requestReveal(id);
}
