import type { DragCancelEvent, DragEndEvent, DragMoveEvent, DragStartEvent } from "@dnd-kit/core";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, Plus } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatedCount } from "../components/AnimatedCount";
import { type ContextMenuTarget, TaskContextMenu } from "../components/TaskContextMenu";
import { toast } from "../components/Toaster";
import { useFlip } from "../lib/flip";
import { FILTER_LABEL, type Task, type TreeRow } from "../lib/types";
import { cn, matchShortcut } from "../lib/utils";
import { completedRowIds, useDescendants, useVisibleRows } from "../store/selectors";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { type DropPos, type RowActions, TaskRow } from "./TaskRow";

const ROW_H = 34;
/** Height of the separator inserted between top-level task groups. */
const SEP_H = 8;
const DRAFT_ID = "__draft__";
const COMPLETED_ID = "__completed__";
/** How long a departed row ghosts before removal (matches the CSS animation). */
const DEPARTING_MS = 480;
/** How long a deleted row ghosts before removal (matches `animate-row-delete`). */
const DELETE_GHOST_MS = 240;
/** How long a row keeps its post-move highlight. */
const FLASH_MS = 1600;

interface Draft {
  key: number;
  parentId: string | null;
  afterId: string | null;
  beforeId: string | null;
  initial: string;
}

/** A row that left the rendered window (regrouped off-screen or deleted). */
interface Departing {
  key: string;
  row: TreeRow;
  startY: number;
  kind: "up" | "down" | "delete";
}

/** Where a row was last rendered, and which group it belonged to. */
interface RenderedRow {
  row: TreeRow;
  startY: number;
  subtreeDone: boolean;
  rootDone: boolean;
}

type DraftKey = "enter" | "blur" | "escape" | "tab" | "shift-tab" | "backspace-empty";

const draftTask = (d: Draft): Task => ({
  id: DRAFT_ID,
  parentId: d.parentId,
  title: "",
  notes: "",
  status: "todo",
  priority: 0,
  dueDate: null,
  startDate: null,
  estimateMinutes: null,
  orderKey: "",
  createdAt: "",
  updatedAt: "",
  completedAt: null,
});

/** The completed section is a projection, not a real task; this row is its header. */
const COMPLETED_HEADER: Task = {
  id: COMPLETED_ID,
  parentId: null,
  title: "Completed",
  notes: "",
  status: "todo",
  priority: 0,
  dueDate: null,
  startDate: null,
  estimateMinutes: null,
  orderKey: "",
  createdAt: "",
  updatedAt: "",
  completedAt: null,
};

const completedHeaderRow = (): TreeRow => ({
  task: COMPLETED_HEADER,
  depth: 0,
  hasChildren: false,
  expanded: false,
  matchesFilter: true,
});

const isHeader = (r: TreeRow | undefined): boolean => r?.task.id === COMPLETED_ID;

/** dnd-kit measures droppables transform-agnostically by default, but the
 * virtual rows are positioned with translateY — ask for the visual rect. */
const measureVisualRect = (el: HTMLElement) => {
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
};

export function ListView() {
  const rows = useVisibleRows();
  const byId = useTasks((s) => s.byId);
  const children = useTasks((s) => s.children);
  const create = useTasks((s) => s.create);
  const update = useTasks((s) => s.update);
  const remove = useTasks((s) => s.remove);
  const move = useTasks((s) => s.move);

  const filter = useUi((s) => s.filter);
  const selectedId = useUi((s) => s.selectedId);
  const detailOpen = useUi((s) => s.detailOpen);
  const select = useUi((s) => s.select);
  const toggleCollapsed = useUi((s) => s.toggleCollapsed);
  const setCollapsed = useUi((s) => s.setCollapsed);
  const collapsed = useUi((s) => s.collapsed);
  const reveal = useUi((s) => s.reveal);
  const hotkey = useUi((s) => s.hotkey);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuTarget | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; pos: Exclude<DropPos, null> } | null>(null);
  const [departing, setDeparting] = useState<Departing[]>([]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const registerRowRef = useCallback((id: string, el: HTMLElement | null) => {
    if (el) rowRefs.current.set(id, el);
    else rowRefs.current.delete(id);
  }, []);
  // Track the pointer ourselves while dragging: dnd-kit's onDragMove can miss
  // the final move before a drop, which made the before/after bands unreliable.
  const pointer = useRef({ x: 0, y: 0 });
  const dragStart = useRef({ x: 0, y: 0 });
  const draftKeyCounter = useRef(0);

  const activeDescendants = useDescendants(activeId);
  const forbidden = useMemo(() => {
    const set = new Set(activeDescendants.map((t) => t.id));
    if (activeId) set.add(activeId);
    return set;
  }, [activeDescendants, activeId]);

  // ------------------------------------------------------------- display rows
  // The tree row list before the completed section is split off, so a draft can
  // still be anchored to a done task and then appear with the open tasks.
  const treeRows = useMemo(() => {
    if (!draft) return rows;
    const afterRow = draft.afterId ? rows.find((r) => r.task.id === draft.afterId) : undefined;
    const beforeRow = draft.beforeId ? rows.find((r) => r.task.id === draft.beforeId) : undefined;
    const parentRow = draft.parentId ? rows.find((r) => r.task.id === draft.parentId) : undefined;
    const depth = afterRow?.depth ?? beforeRow?.depth ?? (parentRow ? parentRow.depth + 1 : 0);
    const draftRow: TreeRow = {
      task: draftTask(draft),
      depth,
      hasChildren: false,
      expanded: false,
      matchesFilter: true,
    };

    const endOfSubtree = (i: number) => {
      let j = i + 1;
      while (j < rows.length && (rows[j]?.depth ?? -1) > (rows[i]?.depth ?? 0)) j++;
      return j;
    };
    if (afterRow) {
      const i = rows.indexOf(afterRow);
      const j = endOfSubtree(i);
      return [...rows.slice(0, j), draftRow, ...rows.slice(j)];
    }
    if (beforeRow) {
      const i = rows.indexOf(beforeRow);
      return [...rows.slice(0, i), draftRow, ...rows.slice(i)];
    }
    if (parentRow) {
      const i = rows.indexOf(parentRow);
      const j = endOfSubtree(i);
      return [...rows.slice(0, j), draftRow, ...rows.slice(j)];
    }
    return [...rows, draftRow];
  }, [rows, draft]);

  const completedOpen = !collapsed[COMPLETED_ID];

  // A family moves together: only a top-level task whose whole tree is done
  // belongs in Completed. If the parent is reopened (or a subtask is un-ticked,
  // which reopens the parent), its still-completed subtasks stay beside it —
  // completed subtasks never split away from an active parent.
  const completedRows = useMemo(() => completedRowIds(treeRows, byId, children), [treeRows, byId, children]);
  const completedCount = completedRows.size;

  // Done tasks collect at the bottom under their own header; the Completed
  // filter is already that section, so it renders without a second header.
  const displayRows = useMemo(() => {
    if (filter === "completed" || completedCount === 0) return treeRows;
    const active = treeRows.filter((r) => !completedRows.has(r.task.id));
    const done = treeRows.filter((r) => completedRows.has(r.task.id));
    return [...active, completedHeaderRow(), ...(completedOpen ? done : [])];
  }, [treeRows, filter, completedCount, completedOpen, completedRows]);

  const toggleCompleted = useCallback(() => toggleCollapsed(COMPLETED_ID), [toggleCollapsed]);

  // -------------------------------------------------------------- virtualizer
  const virtualizer = useVirtualizer({
    count: displayRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 12,
    getItemKey: (i) => displayRows[i]?.task.id ?? i,
  });
  const virtualItems = virtualizer.getVirtualItems();

  // Identity + depth is all that decides a row's position; status edits that
  // keep a task in place must not re-measure or re-animate the whole list.
  const flipKey = useMemo(() => displayRows.map((r) => `${r.task.id}:${r.depth}`).join("|"), [displayRows]);
  useFlip(scrollRef, flipKey);

  // A row belongs to Completed only when its whole subtree is done. That is
  // the group membership to compare when a row vanishes; the task's own status
  // may already have flipped on the optimistic update before the cascade lands.
  const subtreeDone = useMemo(() => {
    const memo = new Map<string, boolean>();
    const visit = (id: string): boolean => {
      const cached = memo.get(id);
      if (cached !== undefined) return cached;
      const task = byId[id];
      const done = Boolean(task && task.status === "done" && (children[id] ?? []).every(visit));
      memo.set(id, done);
      return done;
    };
    return visit;
  }, [byId, children]);

  const rootDone = useCallback(
    (id: string) => {
      let root = id;
      let parent = byId[root]?.parentId ?? null;
      while (parent) {
        root = parent;
        parent = byId[root]?.parentId ?? null;
      }
      return subtreeDone(root);
    },
    [byId, subtreeDone],
  );

  // When a completed task's destination is scrolled out of the virtual window
  // there is no new row to FLIP. Let the old row fly off toward the group it
  // joined instead: a departure is still a move the user should see.
  const previousLayout = useRef(new Map<string, RenderedRow>());
  const departingTimers = useRef(new Set<number>());
  const ghostNonce = useRef(0);
  const [flashing, setFlashing] = useState<Map<string, number>>(new Map());
  const flashNonce = useRef(0);
  const flashTimers = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const current = new Map<string, RenderedRow>();
    for (const vi of virtualItems) {
      const row = displayRows[vi.index];
      if (!row) continue;
      const previousRow = vi.index > 0 ? displayRows[vi.index - 1] : undefined;
      const separated =
        !isHeader(row) && row.depth === 0 && previousRow !== undefined && !isHeader(previousRow);
      current.set(row.task.id, {
        row,
        // The separator is rendered above the row inside VirtualRow, so the
        // task itself starts 8px below the virtualizer's `start`.
        startY: vi.start + (separated ? SEP_H : 0),
        subtreeDone: subtreeDone(row.task.id),
        rootDone: rootDone(row.task.id),
      });
    }
    const changed: { id: string; prev: RenderedRow; task: Task }[] = [];
    const deleted: { id: string; prev: RenderedRow }[] = [];
    const shifted: string[] = [];
    for (const [id, prev] of previousLayout.current) {
      if (id === DRAFT_ID || id === COMPLETED_ID) continue;
      const now = current.get(id);
      if (now) {
        // Still on screen: a change in Completed membership is a move worth
        // highlighting once it lands.
        if (prev.rootDone !== now.rootDone) shifted.push(id);
        continue;
      }
      const task = byId[id];
      if (!task) {
        deleted.push({ id, prev });
        continue;
      }
      if (prev.subtreeDone !== subtreeDone(id) || prev.rootDone !== rootDone(id)) {
        changed.push({ id, prev, task });
      }
    }
    previousLayout.current = current;

    // Only the row that actually changed group flashes; descendants that moved
    // with their parent should not light up one by one.
    const shiftedSet = new Set(shifted);
    const movedRows = shifted.filter((id) => {
      let parent = byId[id]?.parentId ?? null;
      while (parent) {
        if (shiftedSet.has(parent)) return false;
        parent = byId[parent]?.parentId ?? null;
      }
      return true;
    });
    if (movedRows.length) {
      // A fresh nonce per move restarts the CSS animation even when the same
      // row is toggled again before its previous flash has faded.
      const entries = movedRows.map((id) => {
        flashNonce.current += 1;
        return [id, flashNonce.current] as const;
      });
      setFlashing((prev) => {
        const next = new Map(prev);
        for (const [id, nonce] of entries) next.set(id, nonce);
        return next;
      });
      for (const [id, nonce] of entries) {
        const existing = flashTimers.current.get(id);
        if (existing !== undefined) window.clearTimeout(existing);
        const timer = window.setTimeout(() => {
          flashTimers.current.delete(id);
          setFlashing((prev) => {
            if (prev.get(id) !== nonce) return prev;
            const next = new Map(prev);
            next.delete(id);
            return next;
          });
        }, FLASH_MS);
        flashTimers.current.set(id, timer);
      }
    }

    const spawnGhosts = (ghosts: Departing[], ttl: number) => {
      if (!ghosts.length) return;
      setDeparting((d) => [...d, ...ghosts]);
      const timer = window.setTimeout(() => {
        departingTimers.current.delete(timer);
        const keys = new Set(ghosts.map((g) => g.key));
        setDeparting((d) => d.filter((g) => !keys.has(g.key)));
      }, ttl);
      departingTimers.current.add(timer);
    };

    // Deleted rows briefly slide-fade out while rows below glide up via FLIP.
    if (deleted.length) {
      const deletedIds = new Set(deleted.map((d) => d.id));
      const topDeleted = deleted.filter(({ prev }) => !deletedIds.has(prev.row.task.parentId ?? ""));
      spawnGhosts(
        topDeleted.map(({ id, prev }) => {
          ghostNonce.current += 1;
          return {
            key: `del:${id}:${ghostNonce.current}`,
            row: prev.row,
            startY: prev.startY,
            kind: "delete" as const,
          };
        }),
        DELETE_GHOST_MS,
      );
    }

    // A whole completed family leaves together; animate its topmost row only.
    // Rows hidden under an ancestor that is still on screen just collapsed.
    const missing = new Set(changed.map((c) => c.id));
    const hasVisibleAncestor = (id: string): boolean => {
      let parent = byId[id]?.parentId ?? null;
      while (parent) {
        if (current.has(parent)) return true;
        parent = byId[parent]?.parentId ?? null;
      }
      return false;
    };
    const leaving = changed.filter(
      ({ id, prev }) => !missing.has(prev.row.task.parentId ?? "") && !hasVisibleAncestor(id),
    );
    if (!leaving.length) return;

    spawnGhosts(
      leaving.map(({ id, prev, task }) => {
        ghostNonce.current += 1;
        return {
          key: `${id}:${ghostNonce.current}`,
          row: { ...prev.row, task },
          startY: prev.startY,
          kind: prev.rootDone ? ("up" as const) : ("down" as const),
        };
      }),
      DEPARTING_MS,
    );
  });
  useEffect(
    () => () => {
      for (const t of departingTimers.current) window.clearTimeout(t);
      for (const t of flashTimers.current.values()) window.clearTimeout(t);
    },
    [],
  );

  const indexOf = useCallback(
    (id: string | null) => (id ? displayRows.findIndex((r) => r.task.id === id) : -1),
    [displayRows],
  );

  // Focus the focused row once it is mounted/visible.
  useEffect(() => {
    if (!focusedId) return;
    const el = rowRefs.current.get(focusedId);
    if (!el) return;
    const ae = document.activeElement as HTMLElement | null;
    const aeIsRow = ae?.dataset?.rowId ? rowRefs.current.has(ae.dataset.rowId) : false;
    const aeInDraft = ae?.tagName === "TEXTAREA" && ae.closest("[data-row-id]") === el;
    if (ae === document.body || aeIsRow || aeInDraft) {
      if (document.activeElement !== el && !aeInDraft) el.focus({ preventScroll: true });
    }
  }, [focusedId]);

  const indexOfRef = useRef(indexOf);
  indexOfRef.current = indexOf;
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;

  // Reveal requests (command palette, quick capture "View") fire once per
  // nonce: `indexOf` changes on every list mutation, so depending on it
  // (with reveal never cleared) yanked scroll and focus back to the old
  // task on every later edit. The refs read the latest rows/virtualizer;
  // the nonce ref + clearing the consumed reveal stop any repeat, while
  // an as-yet-invisible target (completed section still expanding) is
  // retried on the next rows change without scrolling anywhere meanwhile.
  const lastHandledRevealNonce = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: displayRows is a retry trigger only (refs read the latest rows); the nonce guard makes reruns no-ops once handled
  useEffect(() => {
    if (!reveal || reveal.nonce === lastHandledRevealNonce.current) return;
    const i = indexOfRef.current(reveal.id);
    if (i < 0) return;
    lastHandledRevealNonce.current = reveal.nonce;
    virtualizerRef.current.scrollToIndex(i, { align: "center" });
    setFocusedId(reveal.id);
    useUi.setState({ reveal: null });
  }, [reveal, displayRows]);

  // Scroll a newly selected task into view only when `selectedId` changes —
  // never hijack the user's scroll position when another row is edited.
  useEffect(() => {
    if (!selectedId) return;
    const i = indexOfRef.current(selectedId);
    if (i < 0) return;
    const v = virtualizerRef.current;
    const visible = v.getVirtualItems().some((vi) => vi.key === selectedId);
    if (!visible) v.scrollToIndex(i, { align: "center" });
  }, [selectedId]);

  // Selecting or focusing a done task in the completed section reveals it.
  useEffect(() => {
    const id = selectedId ?? focusedId;
    if (!id) return;
    if (completedRows.has(id) && collapsed[COMPLETED_ID]) setCollapsed([COMPLETED_ID], false);
  }, [selectedId, focusedId, completedRows, collapsed, setCollapsed]);

  // A draft can be created from the Add task button below the completed section;
  // scroll back up to where it actually landed.
  useEffect(() => {
    if (!draft) return;
    const i = indexOf(DRAFT_ID);
    if (i >= 0) virtualizer.scrollToIndex(i, { align: "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, indexOf, virtualizer.scrollToIndex]);

  // ---------------------------------------------------------------- helpers
  const startDraft = useCallback((p: Omit<Draft, "key" | "initial"> & { initial?: string }) => {
    draftKeyCounter.current += 1;
    setDraft({ key: draftKeyCounter.current, initial: "", ...p });
  }, []);

  const moveFocus = useCallback(
    (delta: number) => {
      const taskIdx = displayRows.map((r, i) => (isHeader(r) ? -1 : i)).filter((i) => i >= 0);
      const current = indexOf(focusedId ?? (draft ? DRAFT_ID : null));
      if (current < 0) {
        const firstLast = delta > 0 ? taskIdx[0] : taskIdx[taskIdx.length - 1];
        if (firstLast === undefined) return;
        setFocusedId(displayRows[firstLast]?.task.id ?? null);
        return;
      }
      const pos = taskIdx.indexOf(current);
      const nextPos = Math.max(0, Math.min(taskIdx.length - 1, pos + delta));
      const targetIndex = taskIdx[nextPos];
      if (targetIndex === undefined) return;
      const target = displayRows[targetIndex];
      if (!target) return;
      setDraft(null);
      setFocusedId(target.task.id);
      virtualizer.scrollToIndex(targetIndex, { align: "auto" });
    },
    [focusedId, draft, displayRows, indexOf, virtualizer],
  );

  const commitDraft = useCallback(
    async (value: string, key: DraftKey) => {
      if (!draft) return;
      const title = value.trim();
      if (key === "tab" || key === "shift-tab") {
        // re-parent the draft without losing focus
        if (key === "tab") {
          const anchorId = draft.afterId ?? draft.beforeId;
          const anchor = anchorId ? byId[anchorId] : undefined;
          // A subtask cannot become a parent, so Tab stops at one level.
          if (!anchor || anchor.parentId !== null) return;
          setCollapsed([anchor.id], false);
          setDraft((d) => (d ? { ...d, parentId: anchor.id, afterId: null, beforeId: null } : d));
        } else {
          const parent = draft.parentId ? byId[draft.parentId] : undefined;
          if (!parent) return;
          setCollapsed([parent.id], false);
          setDraft((d) => (d ? { ...d, parentId: parent.parentId, afterId: parent.id, beforeId: null } : d));
        }
        return;
      }
      if (key === "backspace-empty" || key === "escape" || !title) {
        setDraft(null);
        if (key === "backspace-empty") {
          const anchorId = draft.afterId ?? draft.beforeId;
          if (anchorId) {
            setFocusedId(anchorId);
            const i = indexOf(anchorId);
            if (i >= 0) virtualizer.scrollToIndex(i, { align: "auto" });
          }
        }
        return;
      }
      setDraft(null);
      try {
        const created = await create({
          parentId: draft.parentId,
          title,
          afterId: draft.afterId,
          beforeId: draft.beforeId,
        });
        if (key === "enter") {
          startDraft({ parentId: created.parentId, afterId: created.id, beforeId: null });
        } else {
          setFocusedId(created.id);
        }
      } catch (e) {
        toast.error("Couldn't add task", { description: String(e) });
      }
    },
    [draft, byId, create, startDraft, setCollapsed, indexOf, virtualizer],
  );

  const requestDelete = useCallback(
    (task: Task) => {
      const kids = children[task.id]?.length ?? 0;
      if (kids > 0) {
        useUi.setState({ deleteRequest: task.id });
        return;
      }
      const i = indexOf(task.id);
      const row = displayRows[i];
      let prev: string | null = null;
      let next: string | null = null;
      if (row) {
        for (let k = i - 1; k >= 0; k--) {
          const r = displayRows[k];
          if (isHeader(r)) continue;
          if (r && r.depth < row.depth) break;
          if (r && r.depth === row.depth && r.task.parentId === task.parentId) {
            prev = r.task.id;
            break;
          }
        }
        for (let k = i + 1; k < displayRows.length; k++) {
          const r = displayRows[k];
          if (isHeader(r)) continue;
          if (r && r.depth < row.depth) break;
          if (r && r.depth === row.depth && r.task.parentId === task.parentId) {
            next = r.task.id;
            break;
          }
        }
      }
      if (selectedId === task.id) select(null);
      setFocusedId(prev);
      void remove(task.id)
        .then(() => {
          toast("Deleted", {
            description: task.title,
            action: {
              label: "Undo",
              onClick: () => {
                void create({
                  id: task.id,
                  parentId: task.parentId,
                  title: task.title,
                  notes: task.notes,
                  status: task.status,
                  priority: task.priority,
                  dueDate: task.dueDate,
                  startDate: task.startDate,
                  estimateMinutes: task.estimateMinutes,
                  afterId: prev,
                  beforeId: next,
                }).catch((e) => toast.error("Couldn't restore task", { description: String(e) }));
              },
            },
          });
        })
        .catch((e) => toast.error("Couldn't delete task", { description: String(e) }));
    },
    [children, indexOf, displayRows, selectedId, select, remove, create],
  );

  const duplicateTree = useCallback(
    async (task: Task, parentId: string | null, afterId: string | null): Promise<Task | null> => {
      const copy = await create({
        parentId,
        title: task.title,
        notes: task.notes,
        status: task.status === "done" ? "todo" : task.status,
        priority: task.priority,
        dueDate: task.dueDate,
        startDate: task.startDate,
        estimateMinutes: task.estimateMinutes,
        afterId,
      });
      let last: string | null = null;
      for (const childId of children[task.id] ?? []) {
        const child = byId[childId];
        if (!child) continue;
        const c = await duplicateTree(child, copy.id, last);
        last = c?.id ?? last;
      }
      return copy;
    },
    [create, children, byId],
  );

  // --------------------------------------------------------------- row actions
  const actions = useMemo<RowActions>(
    () => ({
      select: (id) => {
        // Clicking a task means the detail pane is the editor; end any draft.
        setDraft(null);
        select(id);
        setFocusedId(id);
      },
      toggleDone: (id) => {
        const t = byId[id];
        if (!t) return;
        void update(id, { status: t.status === "done" ? "todo" : "done" });
      },
      cycleStatus: (id) => {
        const t = byId[id];
        if (!t) return;
        const next = t.status === "todo" ? "inProgress" : t.status === "inProgress" ? "done" : "todo";
        void update(id, { status: next });
      },
      toggleCollapse: (id) => toggleCollapsed(id),
      addChild: (id) => {
        const t = byId[id];
        if (!t || t.parentId !== null) return;
        setCollapsed([id], false);
        startDraft({ parentId: id, afterId: null, beforeId: null });
      },
      addBelow: (id) => {
        const t = byId[id];
        if (!t) return;
        startDraft({ parentId: t.parentId, afterId: id, beforeId: null });
      },
      indent: (id) => {
        const t = byId[id];
        const i = indexOf(id);
        const row = displayRows[i];
        if (!t || !row) return;
        // Subtasks stay one level deep: a task with subtasks cannot become a
        // subtask, and a subtask cannot be indented again.
        if (t.parentId !== null || (children[id]?.length ?? 0) > 0) return;
        for (let k = i - 1; k >= 0; k--) {
          const r = displayRows[k];
          if (!r || isHeader(r)) continue;
          if (r.depth < row.depth) break;
          if (r.depth === row.depth && r.task.parentId === t.parentId && r.task.id !== id) {
            setCollapsed([r.task.id], false);
            void move({ id, newParentId: r.task.id }).catch((e) =>
              toast.error("Couldn't indent task", { description: String(e) }),
            );
            return;
          }
        }
      },
      outdent: (id) => {
        const t = byId[id];
        if (!t?.parentId) return;
        const parent = byId[t.parentId];
        if (!parent) return;
        void move({ id, newParentId: parent.parentId, afterId: parent.id }).catch((e) =>
          toast.error("Couldn't outdent task", { description: String(e) }),
        );
      },
      remove: (id) => {
        const t = byId[id];
        if (t) requestDelete(t);
      },
      duplicate: (id) => {
        const t = byId[id];
        if (!t) return;
        void duplicateTree({ ...t, title: t.title ? `${t.title} (copy)` : t.title }, t.parentId, t.id)
          .then((c) => {
            if (c) toast("Duplicated", { description: c.title });
          })
          .catch((e) => toast.error("Couldn't duplicate task", { description: String(e) }));
      },
    }),
    [
      select,
      byId,
      startDraft,
      update,
      toggleCollapsed,
      setCollapsed,
      move,
      requestDelete,
      indexOf,
      displayRows,
      duplicateTree,
      children,
    ],
  );

  // ----------------------------------------------------------------- keyboard
  const onRowKeyDown = useCallback(
    (row: TreeRow, e: ReactKeyboardEvent<HTMLDivElement>) => {
      const id = row.task.id;
      const t = row.task;
      if (matchShortcut(e, "Enter", { shift: true })) {
        e.preventDefault();
        if (t.parentId === null) {
          setCollapsed([id], false);
          startDraft({ parentId: id, afterId: null, beforeId: null });
        }
      } else if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        startDraft({ parentId: t.parentId, afterId: id, beforeId: null });
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        moveFocus(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        moveFocus(-1);
      } else if (e.key === "ArrowRight" && row.hasChildren) {
        e.preventDefault();
        if (!row.expanded) toggleCollapsed(id);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (row.hasChildren && row.expanded) toggleCollapsed(id);
        else if (t.parentId) {
          setFocusedId(t.parentId);
          const pi = indexOf(t.parentId);
          if (pi >= 0) virtualizer.scrollToIndex(pi, { align: "auto" });
        }
      } else if (e.key === "Tab") {
        e.preventDefault();
        if (e.shiftKey) actions.outdent(id);
        else actions.indent(id);
      } else if (e.key === " " && !e.shiftKey) {
        e.preventDefault();
        actions.toggleDone(id);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        requestDelete(t);
      } else if (e.key === "Escape") {
        setFocusedId(null);
        select(null);
      }
    },
    [
      actions,
      setCollapsed,
      startDraft,
      moveFocus,
      toggleCollapsed,
      virtualizer,
      indexOf,
      requestDelete,
      select,
    ],
  );

  const lastActiveRootId = useCallback(() => {
    for (let k = displayRows.length - 1; k >= 0; k--) {
      const r = displayRows[k];
      if (!r || isHeader(r) || r.task.id === DRAFT_ID) continue;
      if (r.task.parentId === null && !completedRows.has(r.task.id)) return r.task.id;
    }
    return null;
  }, [displayRows, completedRows]);

  const onContainerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      startDraft({ parentId: null, afterId: lastActiveRootId(), beforeId: null });
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus(e.key === "ArrowDown" ? 1 : -1);
    }
  };

  // Right-click a row for the same actions as its 3-dot menu. Text fields keep
  // their native edit menu (the global handler in App.tsx lets them through).
  const onListContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea")) return;
    e.preventDefault();
    const rowEl = target.closest("[data-row-id]") as HTMLElement | null;
    const id = rowEl?.dataset.rowId;
    const row = id && id !== DRAFT_ID ? displayRows.find((r) => r.task.id === id) : undefined;
    setContextMenu(
      row
        ? {
            x: e.clientX,
            y: e.clientY,
            row,
            canIndent: row.task.parentId === null && (children[row.task.id]?.length ?? 0) === 0,
          }
        : null,
    );
  };
  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  // -------------------------------------------------------------------- dnd
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id));
    setDropTarget(null);
    const ev = e.activatorEvent as PointerEvent | undefined;
    const start = { x: ev?.clientX ?? 0, y: ev?.clientY ?? 0 };
    pointer.current = start;
    dragStart.current = start;
  };
  // Horizontal drag is an explicit level change: a rightward drag of ~1.5
  // indent widths nests under the previous sibling (like Tab), a leftward one
  // outdents after the parent (like Shift+Tab). Vertical position still picks
  // the slot when the drag is mostly vertical.
  const INDENT_DRAG = 30;
  const computeTarget = (over: DragEndEvent["over"] | null) => {
    if (!activeId) return null;
    const active = byId[activeId];
    const row = displayRows.find((r) => r.task.id === activeId);
    if (!active || !row) return null;
    const activeHasChildren = (children[activeId]?.length ?? 0) > 0;
    const dx = pointer.current.x - dragStart.current.x;
    const dy = pointer.current.y - dragStart.current.y;
    // Only a mostly-sideways drag changes the level; a reorder with some
    // horizontal drift must still use the before/after bands.
    const sideways = Math.abs(dx) > Math.abs(dy);

    if (sideways && dx >= INDENT_DRAG && active.parentId === null && !activeHasChildren) {
      for (let k = displayRows.indexOf(row) - 1; k >= 0; k--) {
        const r = displayRows[k];
        if (!r || isHeader(r)) continue;
        if (r.depth < row.depth) break;
        if (r.depth === row.depth && r.task.parentId === active.parentId) {
          return { id: r.task.id, pos: "child" as const };
        }
      }
    } else if (sideways && dx <= -INDENT_DRAG) {
      const parent = active.parentId ? byId[active.parentId] : undefined;
      if (parent) return { id: parent.id, pos: "after" as const };
    }

    if (!over) return null;
    const id = String(over.id);
    if (id === activeId || id === COMPLETED_ID || forbidden.has(id)) return null;
    const targetTask = byId[id];
    if (!targetTask) return null;
    const rect = over.rect;
    if (!rect) return null;
    const y = pointer.current.y - rect.top;
    const pos = y < rect.height * 0.28 ? "before" : y > rect.height * 0.72 ? "after" : "child";
    // Keep the tree one subtask deep: a subtask cannot accept children, and a
    // task that already has subtasks cannot be nested under another task.
    if (pos === "child" && (targetTask.parentId !== null || activeHasChildren)) return null;
    if (pos !== "child" && targetTask.parentId !== active.parentId && activeHasChildren) return null;
    return { id, pos: pos as "before" | "after" | "child" };
  };
  // onDragMove (not only onDragOver) keeps the drop band and the sideways
  // indent/outdent feedback in sync while the pointer moves within a row:
  // onDragOver fires only when the droppable under the pointer changes.
  const onDragMove = (e: DragMoveEvent) => setDropTarget(computeTarget(e.over));
  const onDragOver = onDragMove;
  const onDragEnd = (e: DragEndEvent) => {
    const target = computeTarget(e.over);
    const src = activeId;
    setActiveId(null);
    setDropTarget(null);
    if (!target || !src) return;
    const targetTask = byId[target.id];
    if (!targetTask) return;
    if (target.pos === "child") {
      setCollapsed([target.id], false);
      void move({ id: src, newParentId: target.id }).catch((err) =>
        toast.error("Couldn't move task", { description: String(err) }),
      );
    } else {
      void move({
        id: src,
        newParentId: targetTask.parentId,
        beforeId: target.pos === "before" ? target.id : null,
        afterId: target.pos === "after" ? target.id : null,
      }).catch((err) => toast.error("Couldn't move task", { description: String(err) }));
    }
  };
  const onDragCancel = (_e: DragCancelEvent) => {
    setActiveId(null);
    setDropTarget(null);
  };

  useEffect(() => {
    if (!activeId) return;
    const track = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("pointermove", track, true);
    return () => window.removeEventListener("pointermove", track, true);
  }, [activeId]);

  const activeRow = activeId ? displayRows.find((r) => r.task.id === activeId) : undefined;

  const isEmpty = displayRows.length === 0 && !draft;
  const isFiltered = filter !== "all";

  return (
    <div className="flex h-full flex-col">
      {isFiltered ? (
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-sidebar/60 px-6 text-xs text-ink-2">
          <span className="font-medium text-ink">{FILTER_LABEL[filter]}</span>
          <span>· {displayRows.filter((r) => !isHeader(r) && r.depth === 0).length} tasks</span>
          <button
            type="button"
            className="focus-ring ml-1 rounded px-1.5 py-0.5 text-accent-ink hover:bg-hover"
            onClick={() => useUi.getState().setPrefs({ filter: "all" })}
          >
            Show all
          </button>
        </div>
      ) : null}
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        measuring={{ droppable: { measure: measureVisualRect } }}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <div
          ref={scrollRef}
          className="h-full overflow-y-auto outline-none"
          onKeyDown={onContainerKeyDown}
          onContextMenu={onListContextMenu}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setFocusedId(null);
              select(null);
            }
          }}
        >
          <div className="w-full max-w-[1100px] px-6 pb-32 pt-3">
            {isEmpty ? (
              <EmptyState
                hotkey={hotkey}
                filtered={isFiltered}
                onAdd={() => startDraft({ parentId: null, afterId: null, beforeId: null })}
              />
            ) : null}
            <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
              {virtualItems.map((vi) => {
                const row = displayRows[vi.index];
                if (!row) return null;
                const isDraftRow = row.task.id === DRAFT_ID;
                const previousRow = vi.index > 0 ? displayRows[vi.index - 1] : undefined;
                const separated =
                  !isHeader(row) && row.depth === 0 && previousRow !== undefined && !isHeader(previousRow);
                return (
                  <VirtualRow
                    key={row.task.id}
                    row={row}
                    index={vi.index}
                    startY={vi.start}
                    separated={separated}
                    isDraft={isDraftRow}
                    draftInitial={draft?.initial ?? ""}
                    selected={row.task.id === selectedId}
                    focused={row.task.id === focusedId}
                    dimmed={!row.matchesFilter}
                    dropPos={dropTarget?.id === row.task.id ? dropTarget.pos : null}
                    dragging={row.task.id === activeId}
                    truncateTitle={detailOpen}
                    flash={flashing.get(row.task.id)}
                    completedHeader={
                      isHeader(row) ? { open: completedOpen, count: completedCount } : undefined
                    }
                    onToggleCompleted={toggleCompleted}
                    actions={actions}
                    onRowKeyDown={onRowKeyDown}
                    onDraftCommit={commitDraft}
                    measureRef={virtualizer.measureElement}
                    registerRowRef={registerRowRef}
                  />
                );
              })}
              {departing.map((g) => (
                <div
                  key={g.key}
                  aria-hidden
                  inert
                  className="pointer-events-none absolute left-0 top-0 z-20 w-full"
                  style={{ transform: `translateY(${g.startY}px)` }}
                >
                  <div
                    className={
                      g.kind === "delete"
                        ? "animate-row-delete"
                        : g.kind === "up"
                          ? "animate-row-leave-up"
                          : "animate-row-leave-down"
                    }
                  >
                    <TaskRow
                      ghost
                      row={g.row}
                      selected={false}
                      focused={false}
                      dimmed={false}
                      dropPos={null}
                      dragging={false}
                      truncateTitle={detailOpen}
                      flash={g.kind === "delete" ? undefined : 1}
                      actions={actions}
                      onRowKeyDown={() => {}}
                      onDraftCommit={() => {}}
                    />
                  </div>
                </div>
              ))}
            </div>
            {!isEmpty ? (
              <button
                type="button"
                onClick={() => startDraft({ parentId: null, afterId: lastActiveRootId(), beforeId: null })}
                className="focus-ring mt-1 flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] text-muted transition-colors duration-150 hover:bg-hover hover:text-ink"
              >
                <Plus className="size-4" />
                Add task
                <kbd className="ml-1 rounded border border-line px-1 font-mono text-[10px] text-faint">
                  Enter
                </kbd>
              </button>
            ) : null}
          </div>
        </div>
        <DragOverlay dropAnimation={{ duration: 160 }}>
          {activeRow ? (
            <TaskRow
              overlay
              row={activeRow}
              selected={false}
              focused={false}
              dimmed={false}
              dropPos={null}
              dragging={false}
              truncateTitle={detailOpen}
              actions={actions}
              onRowKeyDown={() => {}}
              onDraftCommit={() => {}}
            />
          ) : null}
        </DragOverlay>
      </DndContext>
      {contextMenu ? (
        <TaskContextMenu
          key={`${contextMenu.row.task.id}:${contextMenu.x}:${contextMenu.y}`}
          target={contextMenu}
          actions={actions}
          onClose={closeContextMenu}
        />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------

interface VirtualRowProps {
  row: TreeRow;
  index: number;
  startY: number;
  isDraft: boolean;
  draftInitial: string;
  selected: boolean;
  focused: boolean;
  dimmed: boolean;
  dropPos: DropPos;
  dragging: boolean;
  truncateTitle: boolean;
  flash?: number;
  separated?: boolean;
  completedHeader?: { open: boolean; count: number };
  onToggleCompleted: () => void;
  actions: RowActions;
  onRowKeyDown: (row: TreeRow, e: ReactKeyboardEvent<HTMLDivElement>) => void;
  onDraftCommit: (value: string, key: DraftKey) => void;
  measureRef: (el: HTMLElement | null) => void;
  registerRowRef: (id: string, el: HTMLElement | null) => void;
}

const VirtualRow = memo(function VirtualRow(p: VirtualRowProps) {
  const isCompletedHeader = Boolean(p.completedHeader);
  const { setNodeRef: setDropRef } = useDroppable({
    id: p.row.task.id,
    disabled: p.isDraft || isCompletedHeader,
  });
  const {
    setNodeRef: setDragRef,
    listeners,
    isDragging,
  } = useDraggable({
    id: p.row.task.id,
    disabled: p.isDraft || isCompletedHeader,
  });
  return (
    <div
      ref={(el) => {
        p.measureRef(el);
        setDropRef(el);
      }}
      data-index={p.index}
      data-flip-layer
      className={cn("absolute left-0 w-full", p.completedHeader && "z-10")}
      style={{ transform: `translateY(${p.startY}px)` }}
    >
      {p.separated ? (
        <div aria-hidden className="mx-2 flex h-2 items-center">
          <div className="h-px w-full bg-line" />
        </div>
      ) : null}
      {p.completedHeader ? (
        <button
          type="button"
          onClick={p.onToggleCompleted}
          aria-expanded={p.completedHeader.open}
          className="focus-ring flex h-[38px] w-full items-center gap-2 rounded-md border-t border-line bg-bg px-2 text-[11px] font-medium uppercase tracking-wide text-muted transition-colors duration-150 hover:bg-hover hover:text-ink-2"
        >
          <ChevronRight
            className={cn(
              "size-3.5 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
              p.completedHeader.open && "rotate-90",
            )}
          />
          Completed
          <AnimatedCount
            value={p.completedHeader.count}
            className="tnum rounded bg-muted-bg px-1.5 py-0.5 text-[10px] normal-case tracking-normal text-ink-2"
          />
        </button>
      ) : (
        <TaskRow
          row={p.row}
          isDraft={p.isDraft}
          draftInitial={p.draftInitial}
          selected={p.selected}
          focused={p.focused}
          dimmed={p.dimmed}
          dropPos={p.dropPos}
          dragging={p.dragging}
          truncateTitle={p.truncateTitle}
          flash={p.flash}
          actions={p.actions}
          onRowKeyDown={p.onRowKeyDown}
          onDraftCommit={p.onDraftCommit}
          registerRowRef={p.registerRowRef}
          setDragRef={setDragRef}
          dragListeners={listeners}
          isDraggingHandle={isDragging}
        />
      )}
    </div>
  );
});

function EmptyState({ hotkey, filtered, onAdd }: { hotkey: string; filtered: boolean; onAdd: () => void }) {
  return (
    <div className="flex animate-fade-in flex-col items-center justify-center py-24 text-center">
      <img src="/app-icon.png" alt="" className="size-14 opacity-90" draggable={false} />
      <div className="mt-4 text-[15px] font-semibold text-ink">
        {filtered ? "Nothing matches this view" : "Nothing here yet"}
      </div>
      <div className="mt-1 max-w-sm text-[13px] text-ink-2">
        {filtered
          ? "Try a different filter or add something new."
          : "Capture a thought, then open it to add details, dates and subtasks."}
      </div>
      <div className="mt-5 flex items-center gap-2">
        <button
          type="button"
          onClick={onAdd}
          className="focus-ring h-8 rounded-md bg-ink px-3 text-xs font-medium text-bg hover:bg-ink-2"
        >
          Add your first task
        </button>
      </div>
      {!filtered ? (
        <div className="mt-3 text-[11px] text-muted">
          Press <kbd className="rounded border border-line px-1 font-mono text-[10px]">{hotkey}</kbd> anywhere
          to capture
        </div>
      ) : null}
    </div>
  );
}
