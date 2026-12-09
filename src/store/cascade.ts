import type { Status, Task } from "../lib/types.ts";

export interface CascadePatch {
  byId: Record<string, Task>;
  /** Parent ids that transitioned to done and should collapse into one row. */
  newlyDoneParents: string[];
  /** Parent ids that reopened and should expand so their subtasks are visible. */
  reopenedParents: string[];
}

/**
 * Pure mirror of `internal/db/db.go`'s tree completion rules so optimistic status
 * edits land in a single frame — parent cascade, ancestor completion/reopen,
 * and collapse/expand all happen together instead of flickering in two steps
 * when IPC replies.
 */
export function applyStatusCascade(
  byId: Record<string, Task>,
  children: Record<string, string[]>,
  id: string,
  prevStatus: Status,
  nextTask: Task,
  now: string,
): CascadePatch {
  const nextById: Record<string, Task> = { ...byId, [id]: nextTask };
  const newlyDoneParents: string[] = [];
  const reopenedParents: string[] = [];
  const hasKids = (tid: string) => (children[tid]?.length ?? 0) > 0;

  if (nextTask.status === prevStatus) {
    return { byId: nextById, newlyDoneParents, reopenedParents };
  }

  if (nextTask.status === "done") {
    if (hasKids(id)) newlyDoneParents.push(id);

    // Cascade done down the subtree.
    const stack = [...(children[id] ?? [])];
    while (stack.length) {
      const cid = stack.pop() as string;
      const child = nextById[cid];
      if (child && child.status !== "done") {
        nextById[cid] = { ...child, status: "done", completedAt: now, updatedAt: now };
        if (hasKids(cid)) newlyDoneParents.push(cid);
      }
      stack.push(...(children[cid] ?? []));
    }

    // Complete ancestors whose direct children are now all done.
    let pid = nextTask.parentId;
    while (pid) {
      const parent = nextById[pid];
      if (!parent || parent.status === "done") break;
      const kids = children[pid] ?? [];
      const allDone = kids.length > 0 && kids.every((k) => nextById[k]?.status === "done");
      if (!allDone) break;
      nextById[pid] = { ...parent, status: "done", completedAt: now, updatedAt: now };
      newlyDoneParents.push(pid);
      pid = parent.parentId;
    }
  } else if (prevStatus === "done") {
    if (hasKids(id)) reopenedParents.push(id);
    reopenDoneAncestors(nextById, nextTask.parentId, now, reopenedParents);
  }

  return { byId: nextById, newlyDoneParents, reopenedParents };
}

/**
 * Reopen completed ancestors when an open task arrives (or reopens) under them.
 * Mutates `byId` and appends reopened ids to `reopenedParents`.
 */
export function reopenDoneAncestors(
  byId: Record<string, Task>,
  parentId: string | null,
  now: string,
  reopenedParents: string[],
): void {
  let pid = parentId;
  let guard = 0;
  while (pid && guard < 10_000) {
    guard += 1;
    const parent = byId[pid];
    if (parent?.status !== "done") break;
    byId[pid] = { ...parent, status: "todo", completedAt: null, updatedAt: now };
    reopenedParents.push(pid);
    pid = parent.parentId;
  }
}
