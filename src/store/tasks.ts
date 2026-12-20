import { create } from "zustand";
import { api } from "../lib/api.ts";
import { subtaskDateViolation } from "../lib/constraints.ts";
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

// ------------------------------------------------------- mutation queue
// Every write RPC (create/update/remove/move) runs on its own Go goroutine,
// so firing them back-to-back lets them commit out of order in SQLite, and
// lets a slow older reply overwrite (or resurrect) newer optimistic state.
// Writes are therefore serialized through this FIFO queue: optimistic edits
// still land synchronously at call time, but no RPC starts until every
// earlier-submitted RPC (and its reconciliation) has settled. A failure
// settles its slot and the queue moves on.
let mutationChain: Promise<void> = Promise.resolve();
const mutationLatest = new Map<string, number>();
const mutationPending = new Map<string, number>();
let mutationSeq = 0;

function enqueueMutation<T>(fn: () => Promise<T>): Promise<T> {
  const result = mutationChain.then(fn, fn);
  mutationChain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/** Registers a mutation for ids at submission time; returns its token. */
function beginMutation(ids: Iterable<string>): number {
  const token = ++mutationSeq;
  for (const id of new Set(ids)) {
    mutationLatest.set(id, token);
    mutationPending.set(id, (mutationPending.get(id) ?? 0) + 1);
  }
  return token;
}

function endMutation(ids: Iterable<string>): void {
  for (const id of new Set(ids)) {
    const n = (mutationPending.get(id) ?? 0) - 1;
    if (n <= 0) mutationPending.delete(id);
    else mutationPending.set(id, n);
  }
}

/**
 * Whether a server snapshot for `id` must not be applied: with a token, when
 * a newer mutation was submitted after it; without one (external events),
 * whenever a local mutation for the task is still queued or in flight, so
 * the optimistic state stays ahead of the snapshot.
 */
function isStaleMutation(id: string, token: number | undefined): boolean {
  if (token === undefined) return (mutationPending.get(id) ?? 0) > 0;
  return mutationLatest.get(id) !== token;
}

function ancestorIds(byId: Record<string, Task>, parentId: string | null): string[] {
  const out: string[] = [];
  let cur = parentId;
  let guard = 0;
  while (cur && guard < 10_000) {
    guard++;
    out.push(cur);
    cur = byId[cur]?.parentId ?? null;
  }
  return out;
}

/**
 * Applies a server TaskResult to a snapshot, skipping any task a newer local
 * mutation has superseded (and always skipping the result task's own entry
 * in keyUpdates: the task carries its real destination key, a rebalance
 * entry for it would be the stale pre-move slot).
 */
function reconcileTaskResult(
  byId: Record<string, Task>,
  children: Record<string, string[]>,
  r: TaskResult,
  token: number | undefined,
): { byId: Record<string, Task>; children: Record<string, string[]>; reopened: string[] } {
  const mainStale = isStaleMutation(r.task.id, token);
  const nextById = { ...byId };
  if (!mainStale) nextById[r.task.id] = r.task;
  // Reopened ancestors (open task added under a done parent) land with the
  // result, so the tree never shows a done parent over an open subtask.
  const reopened: string[] = [];
  for (const t of r.changed) {
    if (isStaleMutation(t.id, token)) continue;
    const was = byId[t.id];
    if (was && was.status === "done" && t.status !== "done" && (children[t.id]?.length ?? 0) > 0) {
      reopened.push(t.id);
    }
    nextById[t.id] = t;
  }
  const nextChildren = { ...children };
  if (!mainStale) {
    const prev = byId[r.task.id];
    const oldKey = prev ? keyOf(prev.parentId) : keyOf(r.task.parentId);
    const newKey = keyOf(r.task.parentId);
    if (oldKey !== newKey) {
      nextChildren[oldKey] = (nextChildren[oldKey] ?? []).filter((id) => id !== r.task.id);
      nextChildren[newKey] = insertSorted(nextChildren[newKey] ?? [], r.task.id, nextById);
    } else {
      const list = (nextChildren[newKey] ?? []).filter((id) => id !== r.task.id);
      nextChildren[newKey] = insertSorted(list, r.task.id, nextById);
    }
  }
  if (r.keyUpdates.length) {
    const touched = new Set<string>();
    for (const u of r.keyUpdates) {
      if (u.id === r.task.id || isStaleMutation(u.id, token)) continue;
      const t = nextById[u.id];
      if (t && t.orderKey !== u.orderKey) {
        nextById[u.id] = { ...t, orderKey: u.orderKey };
        touched.add(keyOf(t.parentId));
      }
    }
    for (const k of touched) nextChildren[k] = sortSiblings(nextChildren[k] ?? [], nextById);
  }
  return { byId: nextById, children: nextChildren, reopened };
}

export const useTasks = create<TasksState>((set, get) => ({
  byId: {},
  children: {},
  loaded: false,

  async load() {
    const tasks = await api.listTasks(false);
    // Tasks with a mutation still queued/in flight keep their local
    // optimistic version: this snapshot predates their RPC, so applying it
    // wholesale would revert the edit (or resurrect a pending delete).
    // Their queued RPC reconciles them when it settles.
    const local = get().byId;
    const pending = (id: string) => (mutationPending.get(id) ?? 0) > 0;
    const byId: Record<string, Task> = {};
    for (const t of tasks) {
      const localTask = local[t.id];
      if (pending(t.id)) {
        if (localTask) byId[t.id] = localTask;
      } else {
        byId[t.id] = t;
      }
    }
    for (const t of Object.values(local)) {
      if (pending(t.id) && !byId[t.id]) byId[t.id] = t;
    }
    const children: Record<string, string[]> = {};
    for (const t of Object.values(byId)) {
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
    const doneParents = Object.values(byId)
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
      if (isStaleMutation(u.id, undefined)) continue;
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
    // External results (another window's create) carry no local token:
    // tasks with a local mutation in flight keep their optimistic state.
    const { byId, children, reopened } = reconcileTaskResult(get().byId, get().children, r, undefined);
    set({ byId, children });
    if (reopened.length) useUi.getState().setCollapsed(reopened, false);
  },

  setLocal(task) {
    set((s) => ({ byId: { ...s.byId, [task.id]: task } }));
  },

  async create(input) {
    const id = input.id ?? uuid();
    const parentId = input.parentId ?? null;
    const { byId, children } = get();
    const parent = parentId ? byId[parentId] : undefined;
    if (parent && parent.parentId !== null) {
      throw new Error("Subtasks cannot have subtasks");
    }
    const dateError = parent
      ? subtaskDateViolation({ startDate: input.startDate ?? null, dueDate: input.dueDate ?? null }, parent)
      : null;
    if (dateError) throw new Error(dateError);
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
    const affected = [id, ...ancestorIds(byId, parentId)];
    const token = beginMutation(affected);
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
    const optimisticById = get().byId;
    return enqueueMutation(async () => {
      try {
        const result = await api.createTask({ ...input, id, orderKey });
        const reconciled = reconcileTaskResult(get().byId, get().children, result, token);
        set({ byId: reconciled.byId, children: reconciled.children });
        if (reconciled.reopened.length) useUi.getState().setCollapsed(reconciled.reopened, false);
        return result.task;
      } catch (e) {
        // The server never created the task: drop the optimistic insert
        // (newer edits to it will fail against the server themselves and
        // must not resurrect it) and undo any ancestor reopening that is
        // still exactly the object this create produced.
        set((s) => {
          const rolled = { ...s.byId };
          delete rolled[id];
          for (const aid of affected) {
            if (aid === id || isStaleMutation(aid, token)) continue;
            if (rolled[aid] === optimisticById[aid] && byId[aid]) rolled[aid] = byId[aid];
          }
          const children = { ...s.children };
          const curKey = keyOf(s.byId[id]?.parentId ?? parentId);
          children[curKey] = (children[curKey] ?? []).filter((x) => x !== id);
          if (curKey !== parentKey) {
            children[parentKey] = (children[parentKey] ?? []).filter((x) => x !== id);
          }
          return { byId: rolled, children };
        });
        throw e;
      } finally {
        endMutation(affected);
      }
    });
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

    if (patch.dueDate !== undefined || patch.startDate !== undefined) {
      const all = get().byId;
      const parent = prev.parentId ? all[prev.parentId] : undefined;
      if (parent) {
        const violation = subtaskDateViolation(next, parent);
        if (violation) throw new Error(violation);
      }
      for (const cid of get().children[id] ?? []) {
        const child = all[cid];
        if (!child) continue;
        const violation = subtaskDateViolation(child, next);
        if (violation) throw new Error(violation);
      }
    }

    // Apply the full tree completion cascade and collapse/reopen in one frame so
    // animations never see a half-updated tree before the IPC reply lands.
    const prevById = get().byId;
    const cascade = applyStatusCascade(prevById, get().children, id, prev.status, next, now);
    const affected = Object.keys(cascade.byId).filter((aid) => cascade.byId[aid] !== prevById[aid]);
    const token = beginMutation(affected);
    set({ byId: cascade.byId });
    if (cascade.newlyDoneParents.length) useUi.getState().setCollapsed(cascade.newlyDoneParents, true);
    if (cascade.reopenedParents.length) useUi.getState().setCollapsed(cascade.reopenedParents, false);

    return enqueueMutation(async () => {
      try {
        const saved = await api.updateTask(id, patch);
        const before = get().byId;
        set((s) => {
          const byId = { ...s.byId };
          // Reconcile canonical timestamps and server-side cascade rows,
          // but never over a newer optimistic mutation of the same task
          // (a queued delete must not be resurrected by this reply).
          if (!isStaleMutation(saved.task.id, token)) byId[saved.task.id] = saved.task;
          for (const t of saved.changed) {
            if (!isStaleMutation(t.id, token)) byId[t.id] = t;
          }
          return { byId };
        });
        // Reconcile collapse state if the server touched a parent we did not
        // already handle optimistically.
        const tree = get().children;
        const newlyDone: string[] = [];
        const reopened: string[] = [];
        for (const t of saved.changed) {
          if (isStaleMutation(t.id, token)) continue;
          const was = before[t.id];
          if (!was || (tree[t.id]?.length ?? 0) === 0) continue;
          if (was.status !== "done" && t.status === "done") newlyDone.push(t.id);
          else if (was.status === "done" && t.status !== "done") reopened.push(t.id);
        }
        if (newlyDone.length) useUi.getState().setCollapsed(newlyDone, true);
        if (reopened.length) useUi.getState().setCollapsed(reopened, false);
        return saved.task;
      } catch (e) {
        // Restore each cascaded row this update still owns (its object is
        // untouched and no newer mutation superseded it); newer optimistic
        // edits keep their state and settle with their own queued RPC.
        set((s) => {
          const byId = { ...s.byId };
          let restored = false;
          for (const aid of affected) {
            if (isStaleMutation(aid, token)) continue;
            if (byId[aid] !== cascade.byId[aid]) continue;
            if (prevById[aid]) byId[aid] = prevById[aid];
            else delete byId[aid];
            restored = true;
          }
          return restored ? { byId } : s;
        });
        throw e;
      } finally {
        endMutation(affected);
      }
    });
  },

  async remove(id) {
    const { byId, children } = get();
    if (!byId[id]) return [];
    const ids = descendantsOf(id, children);
    const parentId = byId[id]?.parentId ?? null;
    const parentKey = keyOf(parentId);
    const token = beginMutation(ids);
    set((s) => {
      const nb = { ...s.byId };
      for (const x of ids) delete nb[x];
      const nc = { ...s.children };
      nc[parentKey] = (nc[parentKey] ?? []).filter((x) => x !== id);
      for (const x of ids) delete nc[x];
      return { byId: nb, children: nc };
    });
    return enqueueMutation(async () => {
      try {
        // A success needs no local work: the optimistic removal stands,
        // and if a newer mutation recreated the id its object stays put.
        return await api.deleteTask(id);
      } catch (e) {
        // Restore the removed subtree rows no newer mutation superseded,
        // merging sibling lists instead of overwriting newer edits.
        set((s) => {
          const nb = { ...s.byId };
          for (const aid of ids) {
            if (!isStaleMutation(aid, token) && byId[aid] && !nb[aid]) nb[aid] = byId[aid];
          }
          const nc = { ...s.children };
          for (const k of [parentKey, ...ids]) {
            const prevList = children[k] ?? [];
            const merged = new Set<string>();
            for (const x of prevList) if (nb[x]) merged.add(x);
            for (const x of nc[k] ?? []) if (nb[x]) merged.add(x);
            if (merged.size) nc[k] = sortSiblings([...merged], nb);
            else delete nc[k];
          }
          return { byId: nb, children: nc };
        });
        throw e;
      } finally {
        endMutation(ids);
      }
    });
  },

  async move(input) {
    const { byId, children } = get();
    const task = byId[input.id];
    if (!task) throw new Error("task not found");
    const oldParentKey = keyOf(task.parentId);
    const newParentId = input.newParentId ?? null;
    const newParentKey = keyOf(newParentId);
    if (oldParentKey === newParentKey && input.beforeId === undefined && input.afterId === undefined) return;
    const newParent = newParentId ? byId[newParentId] : undefined;
    if (newParent) {
      if (newParent.parentId !== null) {
        throw new Error("Subtasks cannot have subtasks");
      }
      if ((children[input.id]?.length ?? 0) > 0) {
        throw new Error("A task with subtasks cannot be moved under another task");
      }
      const violation = subtaskDateViolation(task, newParent);
      if (violation) throw new Error(violation);
    }

    const sibs = (children[newParentKey] ?? []).filter((x) => x !== input.id);
    let orderKey: string | undefined;
    try {
      const { afterKey, beforeKey } = neighbours(sibs, byId, input.beforeId, input.afterId);
      orderKey = between(afterKey, beforeKey);
    } catch {
      orderKey = undefined;
    }
    const affected = [input.id, ...ancestorIds(byId, newParentId)];
    const token = beginMutation(affected);
    const prevById = byId;
    let optimisticMoved: Task | undefined;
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
        optimisticMoved = moved;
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
    const optimisticById = get().byId;
    return enqueueMutation(async () => {
      try {
        const result = await api.moveTask({
          ...input,
          beforeId: input.beforeId ?? null,
          afterId: input.afterId ?? null,
        });
        const reconciled = reconcileTaskResult(get().byId, get().children, result, token);
        set({ byId: reconciled.byId, children: reconciled.children });
        if (reconciled.reopened.length) useUi.getState().setCollapsed(reconciled.reopened, false);
      } catch (e) {
        // Put the task back only when this move still owns its optimistic
        // object; a newer mutation's placement stands and settles itself.
        set((s) => {
          const nb = { ...s.byId };
          let changed = false;
          const stillOurs =
            !isStaleMutation(input.id, token) &&
            (optimisticMoved ? s.byId[input.id] === optimisticMoved : s.byId[input.id] === task);
          if (stillOurs) {
            nb[input.id] = task;
            changed = true;
          }
          for (const aid of affected) {
            if (aid === input.id || isStaleMutation(aid, token)) continue;
            if (s.byId[aid] === optimisticById[aid] && prevById[aid]) {
              nb[aid] = prevById[aid];
              changed = true;
            }
          }
          if (!changed) return s;
          const nc = { ...s.children };
          if (stillOurs) {
            const curKey = keyOf(s.byId[input.id]?.parentId ?? task.parentId);
            nc[curKey] = (nc[curKey] ?? []).filter((x) => x !== input.id);
            const restored = [...new Set([...(nc[oldParentKey] ?? []), input.id])];
            nc[oldParentKey] = sortSiblings(
              restored.filter((x) => nb[x]),
              nb,
            );
          }
          return { byId: nb, children: nc };
        });
        throw e;
      } finally {
        endMutation(affected);
      }
    });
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
