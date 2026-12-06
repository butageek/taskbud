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
import { Plus, Sparkles } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../components/Toaster";
import { FILTER_LABEL, type Task, type TreeRow } from "../lib/types";
import { matchShortcut } from "../lib/utils";
import { useDescendants, useVisibleRows } from "../store/selectors";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { type DropPos, type RowActions, TaskRow } from "./TaskRow";

const ROW_H = 34;
const DRAFT_ID = "__draft__";

interface Draft {
  key: number;
  parentId: string | null;
  afterId: string | null;
  beforeId: string | null;
  initial: string;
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
  const select = useUi((s) => s.select);
  const toggleCollapsed = useUi((s) => s.toggleCollapsed);
  const setCollapsed = useUi((s) => s.setCollapsed);
  const openBreakdown = useUi((s) => s.openBreakdown);
  const reveal = useUi((s) => s.reveal);
  const hotkey = useUi((s) => s.hotkey);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; initial: string } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; pos: Exclude<DropPos, null> } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const registerRowRef = useCallback((id: string, el: HTMLElement | null) => {
    if (el) rowRefs.current.set(id, el);
    else rowRefs.current.delete(id);
  }, []);
  const pointerY = useRef(0);
  const draftKeyCounter = useRef(0);

  const activeDescendants = useDescendants(activeId);
  const forbidden = useMemo(() => {
    const set = new Set(activeDescendants.map((t) => t.id));
    if (activeId) set.add(activeId);
    return set;
  }, [activeDescendants, activeId]);

  // ------------------------------------------------------------- display rows
  const displayRows = useMemo(() => {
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

  // -------------------------------------------------------------- virtualizer
  const virtualizer = useVirtualizer({
    count: displayRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 12,
    getItemKey: (i) => displayRows[i]?.task.id ?? i,
  });
  const virtualItems = virtualizer.getVirtualItems();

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

  // Reveal requests (command palette, quick capture "View").
  useEffect(() => {
    if (!reveal) return;
    const i = indexOf(reveal.id);
    if (i >= 0) {
      virtualizer.scrollToIndex(i, { align: "center" });
      setFocusedId(reveal.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.nonce, indexOf, reveal, virtualizer.scrollToIndex]);

  useEffect(() => {
    if (!selectedId) return;
    const i = indexOf(selectedId);
    if (i < 0) return;
    const visible = virtualizer.getVirtualItems().some((vi) => vi.key === selectedId);
    if (!visible) virtualizer.scrollToIndex(i, { align: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, virtualizer.scrollToIndex, virtualizer.getVirtualItems, indexOf]);

  // ---------------------------------------------------------------- helpers
  const startDraft = useCallback((p: Omit<Draft, "key" | "initial"> & { initial?: string }) => {
    setEditing(null);
    draftKeyCounter.current += 1;
    setDraft({ key: draftKeyCounter.current, initial: "", ...p });
  }, []);

  const moveFocus = useCallback(
    (delta: number) => {
      const i = indexOf(focusedId ?? (draft ? DRAFT_ID : null));
      if (i < 0 && displayRows.length) {
        setFocusedId((delta > 0 ? displayRows[0] : displayRows[displayRows.length - 1])?.task.id ?? null);
        return;
      }
      const j = Math.max(0, Math.min(displayRows.length - 1, i + delta));
      const target = displayRows[j];
      if (!target) return;
      setEditing(null);
      setDraft(null);
      setFocusedId(target.task.id);
      virtualizer.scrollToIndex(j, { align: "auto" });
    },
    [focusedId, draft, displayRows, indexOf, virtualizer],
  );

  const commitDraft = useCallback(
    async (value: string, key: DraftKey) => {
      if (!draft) return;
      const title = value.trim();
      if (key === "tab" || key === "shift-tab") {
        // re-parent the draft without losing focus
        setDraft((d) => {
          if (!d) return d;
          if (key === "tab") {
            const anchorId = d.afterId ?? d.beforeId;
            const anchor = anchorId ? byId[anchorId] : undefined;
            if (!anchor) return d;
            return { ...d, parentId: anchor.id, afterId: null, beforeId: null };
          }
          const parent = d.parentId ? byId[d.parentId] : undefined;
          if (!parent) return d;
          setCollapsed([parent.id], false);
          return { ...d, parentId: parent.parentId, afterId: parent.id, beforeId: null };
        });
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
          if (r && r.depth < row.depth) break;
          if (r && r.depth === row.depth && r.task.parentId === task.parentId) {
            prev = r.task.id;
            break;
          }
        }
        for (let k = i + 1; k < displayRows.length; k++) {
          const r = displayRows[k];
          if (r && r.depth < row.depth) break;
          if (r && r.depth === row.depth && r.task.parentId === task.parentId) {
            next = r.task.id;
            break;
          }
        }
      }
      if (selectedId === task.id) select(null);
      setEditing((e) => (e?.id === task.id ? null : e));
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
        select(id);
        setFocusedId(id);
      },
      startEdit: (id, initial = "") => {
        setDraft(null);
        setEditing({ id, initial });
      },
      commitEdit: (id, title, viaKey) => {
        const t = byId[id];
        setEditing(null);
        if (!t) return;
        const v = title.trim();
        if (viaKey === "escape") {
          setFocusedId(id);
          return;
        }
        const bare = !t.notes && !t.dueDate && !t.startDate && !t.estimateMinutes && !children[id]?.length;
        if (!v) {
          if (bare) {
            if (selectedId === id) select(null);
            void remove(id);
          } else {
            void update(id, { title: "Untitled" });
          }
          return;
        }
        if (v !== t.title) void update(id, { title: v });
        if (viaKey === "enter") startDraft({ parentId: t.parentId, afterId: id, beforeId: null });
        else setFocusedId(id);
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
        for (let k = i - 1; k >= 0; k--) {
          const r = displayRows[k];
          if (!r) continue;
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
      breakdown: (id) => {
        const t = byId[id];
        if (t) openBreakdown(id, t.title);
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
      children,
      startDraft,
      remove,
      update,
      toggleCollapsed,
      setCollapsed,
      move,
      requestDelete,
      openBreakdown,
      indexOf,
      displayRows,
      selectedId,
      duplicateTree,
    ],
  );

  // ----------------------------------------------------------------- keyboard
  const onRowKeyDown = useCallback(
    (row: TreeRow, e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (editing?.id === row.task.id) return;
      const id = row.task.id;
      const t = row.task;
      if (matchShortcut(e, "Enter", { shift: true })) {
        e.preventDefault();
        setCollapsed([id], false);
        startDraft({ parentId: id, afterId: null, beforeId: null });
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
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        actions.startEdit(id, `${t.title}${e.key}`);
      }
    },
    [
      editing,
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

  const onContainerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      const last = displayRows[displayRows.length - 1];
      startDraft({
        parentId: null,
        afterId: last?.task.parentId === null ? last.task.id : null,
        beforeId: null,
      });
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus(e.key === "ArrowDown" ? 1 : -1);
    }
  };

  // -------------------------------------------------------------------- dnd
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id));
    setDropTarget(null);
    setEditing(null);
    const ev = e.activatorEvent as PointerEvent | undefined;
    pointerY.current = ev?.clientY ?? 0;
  };
  const onDragMove = (e: DragMoveEvent) => {
    const ev = e.activatorEvent as PointerEvent | undefined;
    pointerY.current = (ev?.clientY ?? 0) + e.delta.y;
  };
  const computeTarget = (over: DragEndEvent["over"] | null) => {
    if (!over || !activeId) return null;
    const id = String(over.id);
    if (id === activeId || forbidden.has(id)) return null;
    const rect = over.rect;
    if (!rect) return null;
    const y = pointerY.current - rect.top;
    const pos = y < rect.height * 0.28 ? "before" : y > rect.height * 0.72 ? "after" : "child";
    return { id, pos: pos as "before" | "after" | "child" };
  };
  const onDragOver = (e: DragMoveEvent) => setDropTarget(computeTarget(e.over));
  const onDragEnd = (e: DragEndEvent) => {
    const target = computeTarget(e.over);
    const src = activeId;
    setActiveId(null);
    setDropTarget(null);
    if (!target || !src) return;
    const targetRow = displayRows.find((r) => r.task.id === target.id);
    if (!targetRow) return;
    if (target.pos === "child") {
      setCollapsed([target.id], false);
      void move({ id: src, newParentId: target.id }).catch((err) =>
        toast.error("Couldn't move task", { description: String(err) }),
      );
    } else {
      void move({
        id: src,
        newParentId: targetRow.task.parentId,
        beforeId: target.pos === "before" ? target.id : null,
        afterId: target.pos === "after" ? target.id : null,
      }).catch((err) => toast.error("Couldn't move task", { description: String(err) }));
    }
  };
  const onDragCancel = (_e: DragCancelEvent) => {
    setActiveId(null);
    setDropTarget(null);
  };

  const activeRow = activeId ? displayRows.find((r) => r.task.id === activeId) : undefined;

  const isEmpty = displayRows.length === 0 && !draft;
  const isFiltered = filter !== "all";

  return (
    <div className="flex h-full flex-col">
      {isFiltered ? (
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-sidebar/60 px-6 text-xs text-ink-2">
          <span className="font-medium text-ink">{FILTER_LABEL[filter]}</span>
          <span>· {displayRows.length} tasks</span>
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
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setFocusedId(null);
              select(null);
            }
          }}
        >
          <div className="mx-auto w-full max-w-[1100px] px-6 pb-32 pt-3">
            {isEmpty ? (
              <EmptyState
                hotkey={hotkey}
                filtered={isFiltered}
                onAdd={() => startDraft({ parentId: null, afterId: null, beforeId: null })}
                onBreakdown={() => openBreakdown(null, "")}
              />
            ) : null}
            <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
              {virtualItems.map((vi) => {
                const row = displayRows[vi.index];
                if (!row) return null;
                const isDraftRow = row.task.id === DRAFT_ID;
                return (
                  <VirtualRow
                    key={row.task.id}
                    row={row}
                    index={vi.index}
                    startY={vi.start}
                    isDraft={isDraftRow}
                    draftInitial={draft?.initial ?? ""}
                    selected={row.task.id === selectedId}
                    focused={row.task.id === focusedId}
                    dimmed={!row.matchesFilter}
                    editing={editing?.id === row.task.id}
                    editInitial={editing?.id === row.task.id ? editing.initial : ""}
                    dropPos={dropTarget?.id === row.task.id ? dropTarget.pos : null}
                    dragging={row.task.id === activeId}
                    actions={actions}
                    onRowKeyDown={onRowKeyDown}
                    onDraftCommit={commitDraft}
                    measureRef={virtualizer.measureElement}
                    registerRowRef={registerRowRef}
                  />
                );
              })}
            </div>
            {!isEmpty ? (
              <button
                type="button"
                onClick={() => {
                  const last = displayRows[displayRows.length - 1];
                  startDraft({
                    parentId: null,
                    afterId: last?.task.parentId === null ? last.task.id : null,
                    beforeId: null,
                  });
                }}
                className="focus-ring mt-1 flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] text-muted hover:bg-hover hover:text-ink"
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
              editing={false}
              editInitial=""
              dropPos={null}
              dragging={false}
              actions={actions}
              onRowKeyDown={() => {}}
              onDraftCommit={() => {}}
            />
          ) : null}
        </DragOverlay>
      </DndContext>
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
  editing: boolean;
  editInitial: string;
  dropPos: DropPos;
  dragging: boolean;
  actions: RowActions;
  onRowKeyDown: (row: TreeRow, e: ReactKeyboardEvent<HTMLDivElement>) => void;
  onDraftCommit: (value: string, key: DraftKey) => void;
  measureRef: (el: HTMLElement | null) => void;
  registerRowRef: (id: string, el: HTMLElement | null) => void;
}

const VirtualRow = memo(function VirtualRow(p: VirtualRowProps) {
  const { setNodeRef: setDropRef } = useDroppable({ id: p.row.task.id, disabled: p.isDraft });
  const {
    setNodeRef: setDragRef,
    listeners,
    isDragging,
  } = useDraggable({ id: p.row.task.id, disabled: p.isDraft });
  return (
    <div
      ref={(el) => {
        p.measureRef(el);
        setDropRef(el);
      }}
      data-index={p.index}
      className="absolute left-0 w-full"
      style={{ transform: `translateY(${p.startY}px)` }}
    >
      <TaskRow
        row={p.row}
        isDraft={p.isDraft}
        draftInitial={p.draftInitial}
        selected={p.selected}
        focused={p.focused}
        dimmed={p.dimmed}
        editing={p.editing}
        editInitial={p.editInitial}
        dropPos={p.dropPos}
        dragging={p.dragging}
        actions={p.actions}
        onRowKeyDown={p.onRowKeyDown}
        onDraftCommit={p.onDraftCommit}
        registerRowRef={p.registerRowRef}
        setDragRef={setDragRef}
        dragListeners={listeners}
        isDraggingHandle={isDragging}
      />
    </div>
  );
});

function EmptyState({
  hotkey,
  filtered,
  onAdd,
  onBreakdown,
}: {
  hotkey: string;
  filtered: boolean;
  onAdd: () => void;
  onBreakdown: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center py-24 text-center">
      <img src="/app-icon.png" alt="" className="size-14 opacity-90" draggable={false} />
      <div className="mt-4 text-[15px] font-semibold text-ink">
        {filtered ? "Nothing matches this view" : "Nothing here yet"}
      </div>
      <div className="mt-1 max-w-sm text-[13px] text-ink-2">
        {filtered
          ? "Try a different filter or add something new."
          : "Capture a thought, then let AI split it into subtasks."}
      </div>
      <div className="mt-5 flex items-center gap-2">
        <button
          type="button"
          onClick={onAdd}
          className="focus-ring h-8 rounded-md bg-ink px-3 text-xs font-medium text-bg hover:bg-ink-2"
        >
          Add your first task
        </button>
        <button
          type="button"
          onClick={onBreakdown}
          className="focus-ring h-8 rounded-md border border-line-strong px-3 text-xs font-medium text-ink hover:bg-hover"
        >
          <Sparkles className="mr-1 inline size-3.5" />
          Break down with AI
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
