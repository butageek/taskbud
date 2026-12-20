import type { DragEndEvent } from "@dnd-kit/core";
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { CornerUpLeft, GripVertical, Plus, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canHaveSubtasks, dateBounds } from "../lib/constraints";
import { formatDue, formatTimestamp } from "../lib/dates";
import {
  PRIORITIES,
  PRIORITY_LABEL,
  type Priority,
  STATUS_LABEL,
  STATUSES,
  type Status,
  type Task,
} from "../lib/types";
import { cn } from "../lib/utils";
import { useChildProgress, useChildren, useTask } from "../store/selectors";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { AnimatedCount } from "./AnimatedCount";
import { DateChip } from "./DateChip";
import { DatePicker } from "./DatePicker";
import { InlineTitle } from "./InlineTitle";
import { PriorityFlag, StatusIcon, TaskCheckbox } from "./StatusIcon";
import { toast } from "./Toaster";
import { Button, IconButton } from "./ui/button";
import { Textarea } from "./ui/input";
import { Select, SelectContent, SelectCustomItem, SelectTrigger, SelectValue } from "./ui/select";
import { Tooltip } from "./ui/tooltip";

const CLOSE_MS = 230;

export function DetailPanel() {
  const detailOpen = useUi((s) => s.detailOpen);
  const selectedId = useUi((s) => s.selectedId);
  const liveTask = useTask(selectedId);
  const closeDetail = useUi((s) => s.closeDetail);
  const select = useUi((s) => s.select);
  const create = useTasks((s) => s.create);
  const update = useTasks((s) => s.update);
  const remove = useTasks((s) => s.remove);
  const byId = useTasks((s) => s.byId);
  const childrenOf = useTasks((s) => s.children);

  // Hold the last shown task briefly while sliding shut so the panel glides out
  // smoothly instead of snapping out of layout.
  const [closingTask, setClosingTask] = useState<Task | null>(null);
  const lastTaskRef = useRef<Task | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const notesDraft = useRef<{ id: string; value: string } | null>(null);
  const titleDraft = useRef<{ id: string; value: string } | null>(null);
  const notesSaveTimer = useRef<number | null>(null);
  const open = detailOpen && Boolean(liveTask);
  if (open && liveTask) lastTaskRef.current = liveTask;

  useEffect(() => {
    if (!liveTask && selectedId) closeDetail();
  }, [liveTask, selectedId, closeDetail]);

  const saveNotes = useCallback(
    (id: string, value: string) => {
      const current = useTasks.getState().byId[id];
      if (!current || current.notes === value) return;
      void update(id, { notes: value }).catch((e) =>
        toast.error("Couldn't save notes", { description: String(e) }),
      );
    },
    [update],
  );

  const saveTitle = useCallback(
    (id: string, value: string) => {
      const current = useTasks.getState().byId[id];
      if (!current) return;
      const t = value.trim();
      if (t && t !== current.title) {
        void update(id, { title: t }).catch((e) =>
          toast.error("Couldn't save title", { description: String(e) }),
        );
      } else if (!t && current.title !== "Untitled") {
        void update(id, { title: "Untitled" }).catch((e) =>
          toast.error("Couldn't save title", { description: String(e) }),
        );
      }
    },
    [update],
  );

  const cancelNotesTimer = useCallback(() => {
    if (notesSaveTimer.current !== null) {
      window.clearTimeout(notesSaveTimer.current);
      notesSaveTimer.current = null;
    }
  }, []);

  const flushNotesDraft = useCallback(() => {
    cancelNotesTimer();
    const notes = notesDraft.current;
    notesDraft.current = null;
    if (notes) saveNotes(notes.id, notes.value);
  }, [cancelNotesTimer, saveNotes]);

  const flushDrafts = useCallback(() => {
    cancelNotesTimer();
    const notes = notesDraft.current;
    notesDraft.current = null;
    const title = titleDraft.current;
    titleDraft.current = null;
    if (notes && title && notes.id === title.id) {
      // One patch for both drafts of the same task, not two racing writes.
      const current = useTasks.getState().byId[notes.id];
      if (current) {
        const patch: { title?: string; notes?: string } = {};
        const t = title.value.trim();
        if (t && t !== current.title) patch.title = t;
        else if (!t && current.title !== "Untitled") patch.title = "Untitled";
        if (notes.value !== current.notes) patch.notes = notes.value;
        if (patch.title !== undefined || patch.notes !== undefined) {
          void update(notes.id, patch).catch((e) =>
            toast.error("Couldn't save changes", { description: String(e) }),
          );
        }
        return;
      }
    }
    if (notes) saveNotes(notes.id, notes.value);
    if (title) saveTitle(title.id, title.value);
  }, [cancelNotesTimer, saveNotes, saveTitle, update]);

  /** Debounced autosave for notes, so a close never loses a long edit. */
  const scheduleNotesSave = useCallback(
    (id: string, value: string) => {
      notesDraft.current = { id, value };
      cancelNotesTimer();
      notesSaveTimer.current = window.setTimeout(flushNotesDraft, 450);
    },
    [cancelNotesTimer, flushNotesDraft],
  );

  // Save any pending title/notes edits whenever the panel closes, switches to
  // another task, or unmounts. The inputs are uncontrolled and the panel can be
  // removed before their blur event runs.
  useEffect(() => {
    const id = liveTask?.id;
    return () => {
      if (id) flushDrafts();
    };
  }, [liveTask?.id, flushDrafts]);

  // Closing the window (or hiding to the tray, then quitting/updating)
  // fires none of the element blur/pointer paths above, so flush pending
  // drafts on the window-level lifecycle signals instead. This only saves
  // the drafts; InlineTitle keeps its own Escape/commit state untouched.
  useEffect(() => {
    if (!open) return;
    const flush = () => {
      if (notesDraft.current || titleDraft.current) flushDrafts();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [open, flushDrafts]);

  // Clicking anywhere outside the flyout closes it. Portalled controls opened
  // from the panel (selects, date pickers), dialogs and the task context menu
  // live outside the aside in the DOM, so they must not count as clicks outside.
  // Clicking a task row/card selects it directly instead of closing and reopening
  // the panel (which flashed because pointerdown closed it before click reopened it).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest("[data-radix-popper-content-wrapper]")) return;
      if (target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      flushDrafts();
      if (target.closest("[data-task-select]")) return;
      closeDetail();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, closeDetail, flushDrafts]);

  useEffect(() => {
    if (open) {
      setClosingTask(null);
      return;
    }
    if (!lastTaskRef.current) return;
    setClosingTask(lastTaskRef.current);
    const timer = window.setTimeout(() => {
      setClosingTask(null);
      lastTaskRef.current = null;
    }, CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open]);

  const task = open ? liveTask : closingTask;

  const crumbs = useMemo(() => {
    const out: Task[] = [];
    let cur = task?.parentId ?? null;
    while (cur) {
      const t = byId[cur];
      if (!t) break;
      out.unshift(t);
      cur = t.parentId;
    }
    return out;
  }, [task?.parentId, byId]);

  const kids = task ? (childrenOf[task.id] ?? []) : [];
  const parentTask = task?.parentId ? byId[task.parentId] : undefined;
  const childTasks = kids.map((id) => byId[id]).filter((t): t is Task => Boolean(t));
  const bounds = dateBounds(parentTask, childTasks);
  const onDelete = () => {
    if (!task) return;
    if (kids.length > 0) {
      useUi.setState({ deleteRequest: task.id });
      return;
    }
    const snapshot = task;
    void remove(snapshot.id)
      .then(() => {
        toast("Deleted", {
          description: snapshot.title,
          action: {
            label: "Undo",
            onClick: () => {
              void create({
                id: snapshot.id,
                parentId: snapshot.parentId,
                title: snapshot.title,
                notes: snapshot.notes,
                status: snapshot.status,
                priority: snapshot.priority,
                dueDate: snapshot.dueDate,
                startDate: snapshot.startDate,
                estimateMinutes: snapshot.estimateMinutes,
              }).catch((e) => toast.error("Couldn't restore task", { description: String(e) }));
            },
          },
        });
      })
      .catch((e) => toast.error("Couldn't delete task", { description: String(e) }));
  };

  const cycleStatus = (t: Task) => {
    const next: Status = t.status === "todo" ? "inProgress" : t.status === "inProgress" ? "done" : "todo";
    void update(t.id, { status: next });
  };

  return (
    <aside
      ref={panelRef}
      aria-hidden={!open}
      inert={!open || undefined}
      className={cn(
        "shrink-0 overflow-hidden bg-bg transition-[width,opacity] duration-220 ease-[cubic-bezier(0.22,1,0.36,1)]",
        open ? "w-[360px] border-l border-line opacity-100" : "w-0 border-l-0 opacity-0",
      )}
    >
      {task ? (
        <div
          className={cn(
            "flex h-full w-[360px] flex-col transition-transform duration-220 ease-[cubic-bezier(0.22,1,0.36,1)]",
            open ? "translate-x-0" : "translate-x-5",
          )}
        >
          <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-2">
            <div className="flex min-w-0 flex-1 items-center gap-1 px-1 text-[12px] text-ink-2">
              {crumbs.length === 0 ? <span className="truncate text-muted">Top level</span> : null}
              {crumbs.slice(-2).map((c, i) => (
                <span key={c.id} className="flex min-w-0 items-center gap-1">
                  {i > 0 ? <span className="text-faint">/</span> : null}
                  <button
                    type="button"
                    onClick={() => select(c.id)}
                    className="focus-ring cursor-pointer truncate rounded px-1 transition-colors hover:bg-hover hover:text-ink"
                    title={c.title}
                  >
                    {c.title}
                  </button>
                </span>
              ))}
            </div>
            <Tooltip content="Move to top level" side="bottom">
              <IconButton
                label="Move to top level"
                onClick={() => void useTasks.getState().move({ id: task.id, newParentId: null })}
                className={cn(!task.parentId && "pointer-events-none opacity-0")}
              >
                <CornerUpLeft />
              </IconButton>
            </Tooltip>
            <IconButton label="Close (Esc)" onClick={closeDetail}>
              <X />
            </IconButton>
          </header>

          <div key={task.id} className="flex-1 overflow-y-auto px-4 pb-4 pt-4 animate-fade-up">
            <div className="flex items-start gap-2.5">
              <TaskCheckbox
                status={task.status}
                size="lg"
                className="mt-1"
                onToggle={() => void update(task.id, { status: task.status === "done" ? "todo" : "done" })}
                onCycle={() => cycleStatus(task)}
              />
              <InlineTitle
                autoFocus={false}
                defaultValue={task.title}
                placeholder="Untitled"
                className={cn(
                  "text-[17px] font-semibold leading-snug transition-colors duration-200",
                  task.status === "done" && "text-muted line-through",
                )}
                onChange={(v) => {
                  titleDraft.current = { id: task.id, value: v };
                }}
                onCommit={(v, reason) => {
                  titleDraft.current = null;
                  if (reason === "escape") return;
                  saveTitle(task.id, v);
                }}
              />
            </div>

            <div className="mt-4 grid grid-cols-[88px_1fr] gap-y-2.5 text-[12.5px]">
              <span className="text-ink-2">Status</span>
              <Select
                value={task.status}
                onValueChange={(v) => void update(task.id, { status: v as Status })}
              >
                <SelectTrigger size="sm" className="h-7">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STATUSES.map((s) => (
                    <SelectCustomItem key={s} value={s}>
                      <StatusIcon status={s} size="sm" />
                      {STATUS_LABEL[s]}
                    </SelectCustomItem>
                  ))}
                </SelectContent>
              </Select>

              <span className="text-ink-2">Priority</span>
              <Select
                value={String(task.priority)}
                onValueChange={(v) => void update(task.id, { priority: Number(v) as Priority })}
              >
                <SelectTrigger size="sm" className="h-7">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PRIORITIES.map((p) => (
                    <SelectCustomItem key={p} value={String(p)}>
                      <PriorityFlag priority={p} />
                      {PRIORITY_LABEL[p]}
                    </SelectCustomItem>
                  ))}
                </SelectContent>
              </Select>

              <span className="text-ink-2">Due date</span>
              <DatePicker
                value={task.dueDate}
                min={bounds.dueMin}
                max={bounds.dueMax}
                onChange={(iso) => void update(task.id, { dueDate: iso })}
              >
                <button
                  type="button"
                  className={cn(
                    "focus-ring h-7 w-fit cursor-pointer rounded-md px-2 text-[12.5px] transition-colors duration-150",
                    task.dueDate ? "bg-muted-bg text-ink hover:bg-active" : "text-muted hover:bg-hover",
                  )}
                >
                  {task.dueDate ? formatDue(task.dueDate) : "Add date"}
                </button>
              </DatePicker>

              <span className="text-ink-2">Start date</span>
              <DatePicker
                value={task.startDate}
                min={bounds.startMin}
                max={bounds.startMax}
                onChange={(iso) => void update(task.id, { startDate: iso })}
              >
                <button
                  type="button"
                  className={cn(
                    "focus-ring h-7 w-fit cursor-pointer rounded-md px-2 text-[12.5px] transition-colors duration-150",
                    task.startDate ? "bg-muted-bg text-ink hover:bg-active" : "text-muted hover:bg-hover",
                  )}
                >
                  {task.startDate ? formatDue(task.startDate) : "Add date"}
                </button>
              </DatePicker>
            </div>

            <section className="mt-5">
              <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted">Notes</div>
              <Textarea
                defaultValue={task.notes}
                placeholder="Add notes…"
                className="autogrow min-h-[60px] rounded-md border-transparent bg-transparent px-0 py-1 text-[13px] transition-[background-color,padding,border-color] duration-150 focus:border-line focus:bg-input focus:px-2"
                onChange={(e) => scheduleNotesSave(task.id, e.currentTarget.value)}
                onBlur={(e) => {
                  notesDraft.current = { id: task.id, value: e.currentTarget.value };
                  flushDrafts();
                }}
              />
            </section>

            {canHaveSubtasks(task) ? <Subtasks task={task} /> : null}
          </div>

          <footer className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2 text-[11px] text-muted">
            <span className="tnum">Created {formatTimestamp(task.createdAt)}</span>
            <span className="text-faint">·</span>
            <span className="tnum">Updated {formatTimestamp(task.updatedAt)}</span>
            <Button variant="dangerGhost" size="sm" className="ml-auto h-7" onClick={onDelete}>
              <Trash2 /> Delete
            </Button>
          </footer>
        </div>
      ) : null}
    </aside>
  );
}

function Subtasks({ task }: { task: Task }) {
  const kids = useChildren(task.id);
  const progress = useChildProgress(task.id);
  const create = useTasks((s) => s.create);
  const update = useTasks((s) => s.update);
  const remove = useTasks((s) => s.remove);
  const move = useTasks((s) => s.move);
  const childrenOf = useTasks((s) => s.children);
  const select = useUi((s) => s.select);
  const [adding, setAdding] = useState(false);
  const [addKey, setAddKey] = useState(0);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  const commitAdd = useCallback(
    (v: string) => {
      const title = v.trim();
      if (title) {
        void create({ parentId: task.id, title }).catch((e) =>
          toast.error("Couldn't add subtask", { description: String(e) }),
        );
      }
    },
    [create, task.id],
  );

  // Same safe delete as the panel's own button and the list: a subtask with
  // children gets the confirmation dialog, a leaf gets an Undo toast that
  // recreates it at its original slot — never a silent subtree cascade.
  const removeSubtask = (k: Task) => {
    if ((childrenOf[k.id]?.length ?? 0) > 0) {
      useUi.setState({ deleteRequest: k.id });
      return;
    }
    const idx = kids.findIndex((x) => x.id === k.id);
    const prev = idx > 0 ? (kids[idx - 1]?.id ?? null) : null;
    const next = idx >= 0 && idx < kids.length - 1 ? (kids[idx + 1]?.id ?? null) : null;
    const snapshot = k;
    void remove(snapshot.id)
      .then(() => {
        toast("Deleted", {
          description: snapshot.title,
          action: {
            label: "Undo",
            onClick: () => {
              void create({
                id: snapshot.id,
                parentId: snapshot.parentId,
                title: snapshot.title,
                notes: snapshot.notes,
                status: snapshot.status,
                priority: snapshot.priority,
                dueDate: snapshot.dueDate,
                startDate: snapshot.startDate,
                estimateMinutes: snapshot.estimateMinutes,
                afterId: prev,
                beforeId: next,
              }).catch((e) => toast.error("Couldn't restore task", { description: String(e) }));
            },
          },
        });
      })
      .catch((e) => toast.error("Couldn't delete task", { description: String(e) }));
  };

  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIndex = kids.findIndex((k) => k.id === active.id);
    const newIndex = kids.findIndex((k) => k.id === over.id);
    const target = kids[newIndex];
    if (oldIndex < 0 || newIndex < 0 || !target) return;
    // Dropping below the anchor places the task after it; dropping above
    // places it before it. The list updates optimistically, like list view.
    const movingDown = newIndex > oldIndex;
    void move({
      id: String(active.id),
      newParentId: task.id,
      beforeId: movingDown ? null : target.id,
      afterId: movingDown ? target.id : null,
    }).catch((err) => toast.error("Couldn't reorder subtask", { description: String(err) }));
  };

  return (
    <section className="mt-5">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Subtasks</span>
        {progress.total > 0 ? (
          <span className="tnum text-[11px] text-muted">
            <AnimatedCount value={progress.done} />/{progress.total}
          </span>
        ) : null}
      </div>
      {progress.total > 0 ? (
        <div className="mb-2 h-1 overflow-hidden rounded-full bg-active">
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{ width: `${(progress.done / progress.total) * 100}%` }}
          />
        </div>
      ) : null}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={kids.map((k) => k.id)} strategy={verticalListSortingStrategy}>
          <ul className="-mx-2">
            {kids.map((k) => (
              <SortableSubtask
                key={k.id}
                task={k}
                onSelect={() => select(k.id)}
                onToggle={() => void update(k.id, { status: k.status === "done" ? "todo" : "done" })}
                onCycle={() =>
                  void update(k.id, {
                    status: k.status === "done" ? "todo" : k.status === "todo" ? "inProgress" : "done",
                  })
                }
                onRemove={() => removeSubtask(k)}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      {adding ? (
        <div className="mt-1 flex items-center gap-2 rounded-md bg-muted-bg px-2 py-1 animate-fade-in">
          <span className="size-3.5 shrink-0 rounded-full border-[1.5px] border-line-strong" />
          <InlineTitle
            key={addKey}
            defaultValue=""
            placeholder="Subtask title…"
            className="text-[13px]"
            onCommit={(v, reason) => {
              if (reason === "escape") {
                setAdding(false);
                return;
              }
              commitAdd(v);
              if (reason === "enter" && v.trim()) {
                setAddKey((k) => k + 1);
              } else {
                setAdding(false);
              }
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="focus-ring mt-1 flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-[12.5px] text-muted transition-colors duration-150 hover:bg-hover hover:text-ink"
        >
          <Plus className="size-3.5" />
          Add subtask
        </button>
      )}
    </section>
  );
}

function SortableSubtask({
  task,
  onSelect,
  onToggle,
  onCycle,
  onRemove,
}: {
  task: Task;
  onSelect: () => void;
  onToggle: () => void;
  onCycle: () => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "group relative flex items-center gap-2 rounded-md px-2 py-1 transition-colors duration-150 hover:bg-hover",
        isDragging && "z-10 bg-bg shadow-pop",
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`Reorder ${task.title || "subtask"}`}
        title="Drag to reorder"
        className={cn(
          "focus-ring -ml-0.5 flex size-4 shrink-0 cursor-grab touch-none items-center justify-center rounded text-faint transition-[opacity,color] duration-150 hover:text-ink-2 active:cursor-grabbing",
          isDragging ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
        )}
      >
        <GripVertical className="size-3.5 -scale-x-100" />
      </button>
      <TaskCheckbox status={task.status} size="sm" onToggle={onToggle} onCycle={onCycle} />
      <button
        type="button"
        className={cn(
          "min-w-0 flex-1 cursor-pointer truncate text-left text-[13px] transition-colors duration-200",
          task.status === "done" && "text-muted line-through",
        )}
        onClick={onSelect}
      >
        {task.title}
      </button>
      <DateChip date={task.dueDate} status={task.status} />
      <PriorityFlag priority={task.priority} />
      <button
        type="button"
        className="focus-ring flex size-5 cursor-pointer items-center justify-center rounded text-faint opacity-0 transition-[opacity,color,background-color] duration-150 hover:bg-active hover:text-danger group-hover:opacity-100"
        aria-label="Delete subtask"
        onClick={onRemove}
      >
        <X className="size-3" />
      </button>
    </li>
  );
}
