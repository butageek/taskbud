import { create } from "zustand";
import { api } from "../lib/api.ts";
import { between } from "../lib/ordering.ts";
import type {
  CreateTaskInput,
  KeyUpdate,
  MoveTaskInput,
  Task,
  TaskResult,
  UpdateTaskInput,
} from "../lib/types";
import { nowIso, uuid } from "../lib/utils.ts";
import { applyStatusCascade, reopenDoneAncestors } from "./cascade.ts";
import { useUi } from "./ui.ts";

export const ROOT = "root";
export const keyOf = (parentId: string | null | undefined): string => parentId ?? ROOT;

interface TasksState {
  byId: Record<string, Task>;
  /** parent key (`ROOT` or task id) → child ids sorted by `orderKey` */
  children: Record<string, string[]>;
  loaded: boolean;

  load: () => Promise<void>;
  applyResult: (r: TaskResult) => void;
  applyKeyUpdates: (updates: KeyUpdate[]) => void;
  setLocal: (task: Task) => void;

  /** Optimistic insert. Resolves with the server's canonical task. */
  create: (input: CreateTaskInput) => Promise<Task>;
  /** Optimistic patch; rolls back on failure. */
  update: (id: string, patch: UpdateTaskInput) => Promise<Task>;
  /** Optimistic delete; resolves with the removed ids. */
  remove: (id: string) => Promise<string[]>;
  /** Optimistic re-parent / reorder. */
  move: (input: MoveTaskInput) => Promise<void>;
}

function cmpKeys(a: Task, b: Task): number {
  return a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0;
}

/** Resolve implicit neighbours for a slot inside a sorted sibling list. */
export function neighbours(
  sibs: string[],
  byId: Record<string, Task>,
  beforeId?: string | null,
  afterId?: string | null,
): { afterKey: string | null; beforeKey: string | null } {
  const idxOf = (id: string | null | undefined) => (id ? sibs.indexOf(id) : -1);
  const bi = idxOf(beforeId);
  const ai = idxOf(afterId);
  if (bi >= 0 && ai >= 0 && ai < bi) {
    return {
      afterKey: byId[sibs[ai] as string]?.orderKey ?? null,
      beforeKey: byId[sibs[bi] as string]?.orderKey ?? null,
    };
  }
  if (bi >= 0) {
    const prev = bi > 0 ? (byId[sibs[bi - 1] as string]?.orderKey ?? null) : null;
    return { afterKey: prev, beforeKey: byId[sibs[bi] as string]?.orderKey ?? null };
  }
  if (ai >= 0) {
    const next = ai < sibs.length - 1 ? (byId[sibs[ai + 1] as string]?.orderKey ?? null) : null;
    return { afterKey: byId[sibs[ai] as string]?.orderKey ?? null, beforeKey: next };
  }
  const last = sibs.length ? (byId[sibs[sibs.length - 1] as string]?.orderKey ?? null) : null;
  return { afterKey: last, beforeKey: null };
}

function insertSorted(list: string[], id: string, byId: Record<string, Task>): string[] {
  const out = [...list];
  const key = byId[id]?.orderKey ?? "";
  let i = 0;
  while (i < out.length && (byId[out[i] as string]?.orderKey ?? "") <= key) i++;
  out.splice(i, 0, id);
  return out;
}

function sortSiblings(ids: string[], byId: Record<string, Task>): string[] {
  return [...ids].sort((a, b) => {
    const ta = byId[a];
    const tb = byId[b];
    if (!ta || !tb) return 0;
    return cmpKeys(ta, tb);
  });
}

function descendantsOf(id: string, children: Record<string, string[]>): string[] {
  const out: string[] = [id];
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop() as string;
    for (const c of children[cur] ?? []) {
      out.push(c);
      stack.push(c);
    }
  }
  return out;
}

export const useTasks = create<TasksState>((set, get) => ({
  byId: {},
  children: {},
  loaded: false,

  async load() {
    const tasks = await api.listTasks(false);
    const byId: Record<string, Task> = {};
    const children: Record<string, string[]> = {};
    for (const t of tasks) {
      byId[t.id] = t;
      const k = keyOf(t.parentId);
      let list = children[k];
      if (!list) {
        list = [];
        children[k] = list;
      }
      list.push(t.id);
    }
    for (const k of Object.keys(children)) children[k] = sortSiblings(children[k] as string[], byId);
    set({ byId, children, loaded: true });
    // Completed parents start collapsed. An explicit expand/collapse choice is
    // kept, and this also tidies trees completed before this behaviour existed.
    const collapsed = useUi.getState().collapsed;
    const doneParents = tasks
      .filter(
        (t) => t.status === "done" && (children[t.id]?.length ?? 0) > 0 && collapsed[t.id] === undefined,
      )
      .map((t) => t.id);
    if (doneParents.length) useUi.getState().setCollapsed(doneParents, true);
  },

  applyKeyUpdates(updates) {
    if (!updates.length) return;
    const { byId, children } = get();
    const next = { ...byId };
    const touched = new Set<string>();
    for (const u of updates) {
      const t = next[u.id];
      if (t && t.orderKey !== u.orderKey) {
        next[u.id] = { ...t, orderKey: u.orderKey };
        touched.add(keyOf(t.parentId));
      }
    }
    const nextChildren = { ...children };
    for (const k of touched) nextChildren[k] = sortSiblings(nextChildren[k] ?? [], next);
    set({ byId: next, children: nextChildren });
  },

  applyResult(r) {
    const { byId, children } = get();
    const prev = byId[r.task.id];
    const nextById = { ...byId, [r.task.id]: r.task };
    // Reopened ancestors (open task added under a done parent) land with the
    // result, so the tree never shows a done parent over an open subtask.
    const reopened: string[] = [];
    for (const t of r.changed) {
      const was = byId[t.id];
      if (was && was.status === "done" && t.status !== "done" && (children[t.id]?.length ?? 0) > 0) {
        reopened.push(t.id);
      }
      nextById[t.id] = t;
    }
    const nextChildren = { ...children };
    const oldKey = prev ? keyOf(prev.parentId) : keyOf(r.task.parentId);
    const newKey = keyOf(r.task.parentId);
    if (oldKey !== newKey) {
      nextChildren[oldKey] = (nextChildren[oldKey] ?? []).filter((id) => id !== r.task.id);
      nextChildren[newKey] = insertSorted(nextChildren[newKey] ?? [], r.task.id, nextById);
    } else {
      const list = (nextChildren[newKey] ?? []).filter((id) => id !== r.task.id);
      nextChildren[newKey] = insertSorted(list, r.task.id, nextById);
    }
    if (r.keyUpdates.length) {
      const touched = new Set<string>();
      for (const u of r.keyUpdates) {
        const t = nextById[u.id];
        if (t && t.orderKey !== u.orderKey) {
          nextById[u.id] = { ...t, orderKey: u.orderKey };
          touched.add(keyOf(t.parentId));
        }
      }
      for (const k of touched) nextChildren[k] = sortSiblings(nextChildren[k] ?? [], nextById);
    }
    set({ byId: nextById, children: nextChildren });
    if (reopened.length) useUi.getState().setCollapsed(reopened, false);
  },

  setLocal(task) {
    set((s) => ({ byId: { ...s.byId, [task.id]: task } }));
  },

  async create(input) {
    const id = input.id ?? uuid();
    const parentId = input.parentId ?? null;
    const { byId, children } = get();
    const parentKey = keyOf(parentId);
    const sibs = children[parentKey] ?? [];
    let orderKey: string | undefined;
    try {
      const { afterKey, beforeKey } = neighbours(sibs, byId, input.beforeId, input.afterId);
      orderKey = between(afterKey, beforeKey);
    } catch {
      orderKey = undefined; // let the server place it
    }
    const now = nowIso();
    const optimistic: Task = {
      id,
      parentId,
      title: input.title,
      notes: input.notes ?? "",
      status: input.status ?? "todo",
      priority: input.priority ?? 0,
      dueDate: input.dueDate ?? null,
      startDate: input.startDate ?? null,
      estimateMinutes: input.estimateMinutes ?? null,
      orderKey: orderKey ?? "\uFFFF",
      createdAt: now,
      updatedAt: now,
      completedAt: input.status === "done" ? now : null,
    };
    const reopened: string[] = [];
    set((s) => {
      const nextById = { ...s.byId, [id]: optimistic };
      if (optimistic.status !== "done") {
        reopenDoneAncestors(nextById, parentId, now, reopened);
      }
      return {
        byId: nextById,
        children: {
          ...s.children,
          [parentKey]: insertSorted(s.children[parentKey] ?? [], id, nextById),
        },
      };
    });
    if (reopened.length) useUi.getState().setCollapsed(reopened, false);
    try {
      const result = await api.createTask({ ...input, id, orderKey });
      get().applyResult(result);
      return result.task;
    } catch (e) {
      if (reopened.length) {
        void get().load();
      } else {
        set((s) => {
          const byId = { ...s.byId };
          delete byId[id];
          const children = {
            ...s.children,
            [parentKey]: (s.children[parentKey] ?? []).filter((x) => x !== id),
          };
          return { byId, children };
        });
      }
      throw e;
    }
  },

  async update(id, patch) {
    const prev = get().byId[id];
    if (!prev) throw new Error("task not found");
    const now = nowIso();
    const next: Task = { ...prev, updatedAt: now };
    if (patch.title !== undefined) next.title = patch.title ?? "";
    if (patch.notes !== undefined) next.notes = patch.notes ?? "";
    if (patch.status !== undefined) {
      next.status = patch.status ?? "todo";
      if (next.status !== prev.status) {
        next.completedAt = next.status === "done" ? now : null;
      } else if (next.status === "done" && !next.completedAt) {
        next.completedAt = now;
      }
    }
    if (patch.priority !== undefined) next.priority = patch.priority ?? 0;
    if (patch.dueDate !== undefined) next.dueDate = patch.dueDate ?? null;
    if (patch.startDate !== undefined) next.startDate = patch.startDate ?? null;
    if (patch.estimateMinutes !== undefined) next.estimateMinutes = patch.estimateMinutes ?? null;

    // Apply the full tree completion cascade and collapse/reopen in one frame so
    // animations never see a half-updated tree before the IPC reply lands.
    const cascade = applyStatusCascade(get().byId, get().children, id, prev.status, next, now);
    const cascaded = cascade.newlyDoneParents.length > 0 || cascade.reopenedParents.length > 0;
    const statusChanged = next.status !== prev.status;
    set({ byId: cascade.byId });
    if (cascade.newlyDoneParents.length) useUi.getState().setCollapsed(cascade.newlyDoneParents, true);
    if (cascade.reopenedParents.length) useUi.getState().setCollapsed(cascade.reopenedParents, false);

    try {
      const saved = await api.updateTask(id, patch);
      const before = get().byId;
      set((s) => {
        const byId = { ...s.byId, [saved.task.id]: saved.task };
        // Reconcile canonical timestamps and any server-side cascade rows.
        for (const t of saved.changed) byId[t.id] = t;
        return { byId };
      });
      // Reconcile collapse state if the server touched a parent we did not
      // already handle optimistically.
      const tree = get().children;
      const newlyDone: string[] = [];
      const reopened: string[] = [];
      for (const t of saved.changed) {
        const was = before[t.id];
        if (!was || (tree[t.id]?.length ?? 0) === 0) continue;
        if (was.status !== "done" && t.status === "done") newlyDone.push(t.id);
        else if (was.status === "done" && t.status !== "done") reopened.push(t.id);
      }
      if (newlyDone.length) useUi.getState().setCollapsed(newlyDone, true);
      if (reopened.length) useUi.getState().setCollapsed(reopened, false);

      return saved.task;
    } catch (e) {
      // Reload when a cascade touched multiple rows, or restore `prev` if no
      // newer optimistic update superseded `next`.
      if (!statusChanged && !cascaded && get().byId[id] === next) {
        set((s) => ({ byId: { ...s.byId, [id]: prev } }));
      } else {
        void get().load();
      }
      throw e;
    }
  },

  async remove(id) {
    const { byId, children } = get();
    if (!byId[id]) return [];
    const ids = descendantsOf(id, children);
    const parentId = byId[id]?.parentId ?? null;
    const parentKey = keyOf(parentId);
    set((s) => {
      const nb = { ...s.byId };
      for (const x of ids) delete nb[x];
      const nc = { ...s.children };
      nc[parentKey] = (nc[parentKey] ?? []).filter((x) => x !== id);
      for (const x of ids) delete nc[x];
      return { byId: nb, children: nc };
    });
    try {
      return await api.deleteTask(id);
    } catch (e) {
      void get().load();
      throw e;
    }
  },

  async move(input) {
    const { byId, children } = get();
    const task = byId[input.id];
    if (!task) throw new Error("task not found");
    const oldParentKey = keyOf(task.parentId);
    const newParentId = input.newParentId ?? null;
    const newParentKey = keyOf(newParentId);
    if (oldParentKey === newParentKey && input.beforeId === undefined && input.afterId === undefined) return;

    const sibs = (children[newParentKey] ?? []).filter((x) => x !== input.id);
    let orderKey: string | undefined;
    try {
      const { afterKey, beforeKey } = neighbours(sibs, byId, input.beforeId, input.afterId);
      orderKey = between(afterKey, beforeKey);
    } catch {
      orderKey = undefined;
    }
    if (orderKey) {
      const now = nowIso();
      const reopened: string[] = [];
      set((s) => {
        const moved: Task = {
          ...task,
          parentId: newParentId,
          orderKey: orderKey as string,
          updatedAt: now,
        };
        const nb = { ...s.byId, [input.id]: moved };
        if (moved.status !== "done") {
          reopenDoneAncestors(nb, newParentId, now, reopened);
        }
        const nc = { ...s.children };
        if (oldParentKey !== newParentKey) {
          nc[oldParentKey] = (nc[oldParentKey] ?? []).filter((x) => x !== input.id);
          nc[newParentKey] = insertSorted(nc[newParentKey] ?? [], input.id, nb);
        } else {
          nc[newParentKey] = insertSorted(sibs, input.id, nb);
        }
        return { byId: nb, children: nc };
      });
      if (reopened.length) useUi.getState().setCollapsed(reopened, false);
    }
    try {
      const result = await api.moveTask({
        ...input,
        beforeId: input.beforeId ?? null,
        afterId: input.afterId ?? null,
      });
      get().applyResult(result);
    } catch (e) {
      // Reload from SQLite instead of restoring a stale full-store snapshot
      // that could wipe out concurrent mutations.
      void get().load();
      throw e;
    }
  },
}));

export function selectDescendantIds(state: TasksState, id: string): string[] {
  return descendantsOf(id, state.children);
}

export function selectSubtree(state: TasksState, id: string): Task[] {
  return descendantsOf(id, state.children)
    .map((x) => state.byId[x])
    .filter((t): t is Task => Boolean(t));
}
