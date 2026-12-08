import { differenceInCalendarDays } from "date-fns";
import { useMemo } from "react";
import { useTodayIso } from "../hooks/useToday.ts";
import { fromISO, isOverdue, today as todayFn } from "../lib/dates.ts";
import type { FilterId, Task, TreeRow } from "../lib/types.ts";
import { keyOf, useTasks } from "./tasks.ts";
import { useUi } from "./ui.ts";

export function matchesFilter(
  task: Task,
  filter: FilterId,
  showCompleted: boolean,
  today = todayFn(),
): boolean {
  if (filter === "completed") return task.status === "done";
  if (!showCompleted && task.status === "done") return false;
  switch (filter) {
    case "all":
      return true;
    case "today": {
      if (task.status === "done") return false;
      const d = fromISO(task.dueDate);
      return Boolean(d && d.getTime() <= today.getTime());
    }
    case "upcoming": {
      if (task.status === "done") return false;
      const d = fromISO(task.dueDate);
      if (!d) return false;
      const diff = differenceInCalendarDays(d, today);
      return diff >= 1 && diff < 7;
    }
    case "inProgress":
      return task.status === "inProgress";
    case "noDate":
      return task.dueDate === null && task.status !== "done";
    default:
      return true;
  }
}

/**
 * Counts for the sidebar filters. The sidebar is a parent-task view: only
 * top-level tasks count, so subtask status/dates never inflate a badge.
 */
export function filterCounts(
  byId: Record<string, Task>,
  showCompleted: boolean,
  today = todayFn(),
): Record<FilterId, number> {
  const counts: Record<FilterId, number> = {
    all: 0,
    today: 0,
    upcoming: 0,
    inProgress: 0,
    completed: 0,
    noDate: 0,
  };
  for (const t of Object.values(byId)) {
    if (t.parentId !== null) continue;
    if (t.status === "done") {
      counts.completed += 1;
      if (showCompleted) counts.all += 1;
      continue;
    }
    counts.all += 1;
    const d = fromISO(t.dueDate);
    if (!d) counts.noDate += 1;
    else {
      const diff = differenceInCalendarDays(d, today);
      if (diff <= 0) counts.today += 1;
      else if (diff < 7) counts.upcoming += 1;
    }
    if (t.status === "inProgress") counts.inProgress += 1;
  }
  return counts;
}

export function isOverdueTask(t: Task): boolean {
  return isOverdue(t.dueDate, t.status);
}

export function useTask(id: string | null | undefined): Task | undefined {
  return useTasks((s) => (id ? s.byId[id] : undefined));
}

export function useChildren(parentId: string | null | undefined): Task[] {
  const ids = useTasks((s) => s.children[keyOf(parentId)]);
  const byId = useTasks((s) => s.byId);
  return useMemo(() => (ids ?? []).map((id) => byId[id]).filter((t): t is Task => Boolean(t)), [ids, byId]);
}

export function useDescendants(id: string | null | undefined): Task[] {
  const children = useTasks((s) => s.children);
  const byId = useTasks((s) => s.byId);
  return useMemo(() => {
    if (!id) return [];
    const out: Task[] = [];
    const stack = [...(children[id] ?? [])];
    while (stack.length) {
      const cur = stack.pop() as string;
      const t = byId[cur];
      if (t) out.push(t);
      stack.push(...(children[cur] ?? []));
    }
    return out;
  }, [id, children, byId]);
}

/** Progress over direct children: { done, total } */
export function useChildProgress(id: string | null | undefined): { done: number; total: number } {
  const kids = useChildren(id);
  const done = kids.filter((k) => k.status === "done").length;
  return { done, total: kids.length };
}

/** Flattened visible rows for the list/timeline views (respects filter + collapsed). */
export function useVisibleRows(): TreeRow[] {
  const byId = useTasks((s) => s.byId);
  const children = useTasks((s) => s.children);
  const filter = useUi((s) => s.filter);
  const showCompleted = useUi((s) => s.showCompleted);
  const collapsed = useUi((s) => s.collapsed);
  const todayIso = useTodayIso();
  return useMemo(
    () => buildRows(byId, children, filter, showCompleted, collapsed, fromISO(todayIso) ?? todayFn()),
    [byId, children, filter, showCompleted, collapsed, todayIso],
  );
}

export function buildRows(
  byId: Record<string, Task>,
  children: Record<string, string[]>,
  filter: FilterId,
  showCompleted: boolean,
  collapsed: Record<string, boolean>,
  today = todayFn(),
): TreeRow[] {
  // The sidebar filters select top-level tasks; a task's whole visible subtree
  // is context. The Completed filter always uses completed trees, even when
  // "Show completed" is off for the other views.
  const base = buildBaseRows(byId, children, filter === "completed" ? true : showCompleted, collapsed, today);
  if (filter === "all") return base;

  const rootMatches = new Map<string, boolean>();
  const rootOf = (id: string): string => {
    let cur = id;
    let parent = byId[cur]?.parentId ?? null;
    while (parent) {
      cur = parent;
      parent = byId[cur]?.parentId ?? null;
    }
    return cur;
  };
  return base.filter((r) => {
    const rootId = rootOf(r.task.id);
    let m = rootMatches.get(rootId);
    if (m === undefined) {
      const root = byId[rootId];
      m = Boolean(root && matchesFilter(root, filter, showCompleted, today));
      rootMatches.set(rootId, m);
    }
    return m;
  });
}

/** The visible tree for the All view, which every sidebar filter slices by root. */
function buildBaseRows(
  byId: Record<string, Task>,
  children: Record<string, string[]>,
  showCompleted: boolean,
  collapsed: Record<string, boolean>,
  today = todayFn(),
): TreeRow[] {
  const matchCache = new Map<string, boolean>();
  const anyMatch = (id: string): boolean => {
    const cached = matchCache.get(id);
    if (cached !== undefined) return cached;
    const t = byId[id];
    if (!t) return false;
    let m = matchesFilter(t, "all", showCompleted, today);
    if (!m) {
      for (const c of children[id] ?? []) {
        if (anyMatch(c)) {
          m = true;
          break;
        }
      }
    }
    matchCache.set(id, m);
    return m;
  };
  const rows: TreeRow[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const id of children[keyOf(parentId)] ?? []) {
      const t = byId[id];
      if (!t || !anyMatch(id)) continue;
      const self = matchesFilter(t, "all", showCompleted, today);
      const kids = children[id] ?? [];
      const visibleKids = kids.some(anyMatch);
      const expanded = visibleKids && (!collapsed[id] || !self);
      rows.push({ task: t, depth, hasChildren: visibleKids, expanded, matchesFilter: self });
      if (expanded) walk(id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

/**
 * Ids of rows that belong in the Completed section. A row moves only when its
 * whole top-level task tree is done, so reopening a parent keeps its completed
 * subtasks beside it instead of splitting the family across two sections.
 */
export function completedRowIds(
  rows: TreeRow[],
  byId: Record<string, Task>,
  children: Record<string, string[]>,
): Set<string> {
  const subtreeDone = new Map<string, boolean>();
  const done = (id: string): boolean => {
    const cached = subtreeDone.get(id);
    if (cached !== undefined) return cached;
    const t = byId[id];
    const ok = Boolean(t && t.status === "done" && (children[id] ?? []).every(done));
    subtreeDone.set(id, ok);
    return ok;
  };
  const top = (id: string): string => {
    let cur = id;
    let parent = byId[cur]?.parentId ?? null;
    while (parent) {
      cur = parent;
      parent = byId[cur]?.parentId ?? null;
    }
    return cur;
  };
  const roots = new Map<string, boolean>();
  const out = new Set<string>();
  for (const r of rows) {
    if (!r.matchesFilter) continue;
    const root = top(r.task.id);
    let ok = roots.get(root);
    if (ok === undefined) {
      ok = done(root);
      roots.set(root, ok);
    }
    if (ok) out.add(r.task.id);
  }
  return out;
}

/** Root-level tasks (or all tasks when subtasks are shown) matching the active filter. */
export function useBoardTasks(): Task[] {
  const showSubtasks = useUi((s) => s.showSubtasksOnBoard);
  const filter = useUi((s) => s.filter);
  const byId = useTasks((s) => s.byId);
  const children = useTasks((s) => s.children);
  const showCompleted = useUi((s) => s.showCompleted);
  const todayIso = useTodayIso();
  return useMemo(() => {
    const today = fromISO(todayIso) ?? todayFn();
    const all = showSubtasks
      ? Object.values(byId)
      : (children[keyOf(null)] ?? []).map((id) => byId[id]).filter((t): t is Task => Boolean(t));
    const sorted = [...all].sort((a, b) => {
      if (a.parentId !== b.parentId) {
        const ka = `${a.parentId ?? ""}\u0000${a.orderKey}`;
        const kb = `${b.parentId ?? ""}\u0000${b.orderKey}`;
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      }
      return a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0;
    });
    const rootOf = (id: string): string => {
      let cur = id;
      let parent = byId[cur]?.parentId ?? null;
      while (parent) {
        cur = parent;
        parent = byId[cur]?.parentId ?? null;
      }
      return cur;
    };
    const effectiveShowCompleted = filter === "completed" ? true : showCompleted;
    return sorted.filter((t) => {
      if (!effectiveShowCompleted && t.status === "done") return false;
      if (filter === "all") return true;
      const root = byId[rootOf(t.id)];
      return Boolean(root && matchesFilter(root, filter, effectiveShowCompleted, today));
    });
  }, [showSubtasks, filter, byId, children, showCompleted, todayIso]);
}
