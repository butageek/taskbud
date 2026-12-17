import type { DragEndEvent, DragOverEvent, DragStartEvent } from "@dnd-kit/core";
import {
  closestCorners,
  DndContext,
  DragOverlay,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatedCount } from "../components/AnimatedCount";
import { DateChip } from "../components/DateChip";
import { PriorityFlag, StatusIcon, TaskCheckbox } from "../components/StatusIcon";
import { toast } from "../components/Toaster";
import { useFlip } from "../lib/flip";
import { FILTER_LABEL, STATUS_LABEL, STATUSES, type Status, type Task } from "../lib/types";
import { cn } from "../lib/utils";
import { useBoardTasks, useChildProgress, useTask } from "../store/selectors";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";

const COLUMN_W = 280;
/** How long a moved card keeps its post-move highlight. */
const FLASH_MS = 1600;

export function KanbanView() {
  const tasks = useBoardTasks();
  const update = useTasks((s) => s.update);
  const move = useTasks((s) => s.move);
  const byId = useTasks((s) => s.byId);
  const filter = useUi((s) => s.filter);
  const select = useUi((s) => s.select);
  const setPrefs = useUi((s) => s.setPrefs);
  const selectedId = useUi((s) => s.selectedId);
  const showSubtasksOnBoard = useUi((s) => s.showSubtasksOnBoard);
  const [activeId, setActiveId] = useState<string | null>(null);
  // Keep cross-column hover previews in local UI state so dragging over Done
  // never cascades completion onto subtasks in SQLite before the user drops.
  const [dragPreview, setDragPreview] = useState<{ id: string; status: Status } | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const [dragSettling, setDragSettling] = useState(false);
  const settleTimer = useRef<number | null>(null);
  const [flashing, setFlashing] = useState<Map<string, number>>(new Map());
  const flashNonce = useRef(0);
  const flashTimers = useRef(new Map<string, number>());
  const previousStatus = useRef(new Map(tasks.map((t) => [t.id, t.status])));

  const displayTasks = useMemo(() => {
    if (!dragPreview) return tasks;
    return tasks.map((t) => (t.id === dragPreview.id ? { ...t, status: dragPreview.status } : t));
  }, [tasks, dragPreview]);

  // Cards carry their column in the key: a status change re-parents the card
  // into another column, which is exactly the move worth animating.
  const flipKey = useMemo(() => displayTasks.map((t) => `${t.status}:${t.id}`).join("|"), [displayTasks]);
  // dnd-kit owns card transforms while a drag is live; only replay layout
  // changes made outside a drag (checkbox click, detail pane). Keep FLIP off
  // for one sortable transition after the drop, then take a fresh baseline.
  useFlip(boardRef, flipKey, !activeId && !dragSettling);

  useEffect(
    () => () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
      for (const t of flashTimers.current.values()) window.clearTimeout(t);
    },
    [],
  );

  // A card that changes column outside a drag keeps a highlight after it lands.
  useEffect(() => {
    const next = new Map(tasks.map((t) => [t.id, t.status]));
    if (activeId || dragSettling) {
      previousStatus.current = next;
      return;
    }
    const moved = [...next]
      .filter(([id, status]) => {
        const before = previousStatus.current.get(id);
        return before !== undefined && before !== status;
      })
      .map(([id]) => id);
    previousStatus.current = next;
    if (!moved.length) return;

    const movedSet = new Set(moved);
    const top = moved.filter((id) => {
      let parent = byId[id]?.parentId ?? null;
      while (parent) {
        if (movedSet.has(parent)) return false;
        parent = byId[parent]?.parentId ?? null;
      }
      return true;
    });
    if (!top.length) return;

    const entries = top.map((id) => {
      flashNonce.current += 1;
      return [id, flashNonce.current] as const;
    });
    setFlashing((prev) => {
      const nextSet = new Map(prev);
      for (const [id, nonce] of entries) nextSet.set(id, nonce);
      return nextSet;
    });
    for (const [id, nonce] of entries) {
      const existing = flashTimers.current.get(id);
      if (existing !== undefined) window.clearTimeout(existing);
      const timer = window.setTimeout(() => {
        flashTimers.current.delete(id);
        setFlashing((prev) => {
          if (prev.get(id) !== nonce) return prev;
          const nextSet = new Map(prev);
          nextSet.delete(id);
          return nextSet;
        });
      }, FLASH_MS);
      flashTimers.current.set(id, timer);
    }
  }, [tasks, activeId, dragSettling, byId]);

  const settleFlip = () => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    setDragSettling(true);
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      setDragSettling(false);
    }, 260);
  };

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const isColumn = (id: string) => (STATUSES as readonly string[]).includes(id);
  const columnOf = (id: string | null): Status | null => {
    if (!id) return null;
    if (dragPreview && dragPreview.id === id) return dragPreview.status;
    return byId[id]?.status ?? null;
  };

  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id);
    if (settleTimer.current !== null) {
      window.clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
    setDragSettling(false);
    setActiveId(id);
    const col = byId[id]?.status ?? null;
    setDragPreview(col ? { id, status: col } : null);
  };

  const onDragOver = (e: DragOverEvent) => {
    if (!activeId || !e.over) return;
    const overId = String(e.over.id);
    const targetStatus: Status | null = isColumn(overId) ? (overId as Status) : columnOf(overId);
    if (!targetStatus) return;
    setDragPreview((prev) =>
      prev && prev.id === activeId && prev.status === targetStatus
        ? prev
        : { id: activeId, status: targetStatus },
    );
  };

  const onDragCancel = () => {
    setActiveId(null);
    setDragPreview(null);
    settleFlip();
  };

  const onDragEnd = (e: DragEndEvent) => {
    const src = activeId;
    const previewStatus = dragPreview?.status ?? null;
    setActiveId(null);
    setDragPreview(null);
    settleFlip();
    if (!src || !e.over) return;
    const task = byId[src];
    if (!task) return;
    const overId = String(e.over.id);
    const targetStatus: Status =
      previewStatus ?? (isColumn(overId) ? (overId as Status) : (byId[overId]?.status ?? task.status));

    if (targetStatus !== task.status) {
      void update(src, { status: targetStatus }).catch((err) =>
        toast.error("Couldn't update status", { description: String(err) }),
      );
    }
    if (isColumn(overId) || overId === src) return;

    const over = byId[overId];
    if (!over || over.parentId !== task.parentId) return;
    const sibs = displayTasks
      .filter((t) => t.parentId === task.parentId && t.status === targetStatus)
      .map((t) => t.id);
    const oldIndex = sibs.indexOf(src);
    const newIndex = sibs.indexOf(overId);
    if (oldIndex >= 0 && newIndex >= 0 && oldIndex !== newIndex) {
      const afterId = newIndex > oldIndex ? overId : (sibs[newIndex - 1] ?? null);
      void move({
        id: src,
        newParentId: task.parentId,
        afterId,
        beforeId: afterId ? null : overId,
      }).catch((err) => toast.error("Couldn't reorder task", { description: String(err) }));
    }
  };

  const toggleDone = (id: string) => {
    const t = byId[id];
    if (!t) return;
    void update(id, { status: t.status === "done" ? "todo" : "done" }).catch((err) =>
      toast.error("Couldn't update task", { description: String(err) }),
    );
  };

  const cycleStatus = (id: string) => {
    const t = byId[id];
    if (!t) return;
    const next: Status = t.status === "todo" ? "inProgress" : t.status === "inProgress" ? "done" : "todo";
    void update(id, { status: next }).catch((err) =>
      toast.error("Couldn't update task", { description: String(err) }),
    );
  };

  const activeTask = activeId ? displayTasks.find((t) => t.id === activeId) : undefined;
  const isFiltered = filter !== "all";

  return (
    <div className="flex h-full flex-col">
      {isFiltered ? (
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-sidebar/60 px-6 text-xs text-ink-2">
          <span className="font-medium text-ink">{FILTER_LABEL[filter]}</span>
          <span>· {tasks.length} tasks</span>
          <button
            type="button"
            className="focus-ring ml-1 rounded px-1.5 py-0.5 text-accent-ink transition-colors hover:bg-hover"
            onClick={() => setPrefs({ filter: "all" })}
          >
            Show all
          </button>
        </div>
      ) : null}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <div ref={boardRef} className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden">
          <div className="flex h-full min-w-max items-stretch gap-4 px-6 py-4">
            {STATUSES.map((status) => (
              <Column
                key={status}
                status={status}
                tasks={displayTasks.filter((t) => t.status === status)}
                flashing={flashing}
                activeId={activeId}
                dropHighlight={Boolean(activeId && dragPreview?.status === status)}
                selectedId={selectedId}
                onSelect={select}
                onToggleDone={toggleDone}
                onCycleStatus={cycleStatus}
                onAdd={() => {
                  void useTasks
                    .getState()
                    .create({ title: "New task", status })
                    .then((t) => select(t.id));
                }}
              />
            ))}
            <div className="flex w-56 shrink-0 flex-col items-start justify-start pt-1 text-[12px] text-ink-2">
              <div className="rounded-lg border border-dashed border-line-strong p-3">
                <div className="font-medium text-ink">Tips</div>
                <ul className="mt-1 list-disc space-y-1 pl-4">
                  <li>Drag cards between columns to change status.</li>
                  <li>Click a circle to complete, or Shift-click to cycle.</li>
                  <li>Click a card to open details and subtasks.</li>
                  <li>
                    <button
                      type="button"
                      className="text-accent-ink hover:underline"
                      onClick={() => setPrefs({ showSubtasksOnBoard: !showSubtasksOnBoard })}
                    >
                      {showSubtasksOnBoard ? "Hide" : "Show"} subtasks as cards
                    </button>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }}>
          {activeTask ? (
            <Card
              task={activeTask}
              overlay
              selected={false}
              onClick={() => {}}
              onToggleDone={() => {}}
              onCycleStatus={() => {}}
            />
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

function Column({
  status,
  tasks,
  flashing,
  activeId,
  dropHighlight,
  selectedId,
  onSelect,
  onToggleDone,
  onCycleStatus,
  onAdd,
}: {
  status: Status;
  tasks: Task[];
  flashing: Map<string, number>;
  activeId: string | null;
  dropHighlight: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onToggleDone: (id: string) => void;
  onCycleStatus: (id: string) => void;
  onAdd: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status, data: { column: true } });
  const empty = tasks.length === 0;
  const highlighted = isOver || dropHighlight;
  return (
    <section ref={setNodeRef} className="flex shrink-0 flex-col rounded-xl" style={{ width: COLUMN_W }}>
      <header className="flex h-9 items-center gap-2 px-1">
        <StatusIcon status={status} size="sm" />
        <span className="text-[13px] font-semibold text-ink">{STATUS_LABEL[status]}</span>
        <AnimatedCount value={tasks.length} className="tnum text-[11px] text-muted" />
        <button
          type="button"
          onClick={onAdd}
          className="focus-ring ml-auto flex size-6 cursor-pointer items-center justify-center rounded text-muted transition-[color,background-color,transform] duration-150 hover:bg-hover hover:text-ink active:scale-95"
          aria-label={`Add task in ${STATUS_LABEL[status]}`}
          title="Add task"
        >
          <Plus className="size-4" />
        </button>
      </header>
      <SortableContext items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <div
          className={cn(
            "flex min-h-[120px] flex-1 flex-col gap-2 overflow-y-auto rounded-xl p-2 transition-[background-color,box-shadow] duration-200",
            status === "done" ? "bg-sidebar" : "bg-muted-bg",
            highlighted && "bg-accent-soft/50 ring-2 ring-inset ring-accent/40",
          )}
        >
          {tasks.map((t) => (
            <SortableCard
              key={t.id}
              task={t}
              selected={t.id === selectedId}
              dragging={t.id === activeId}
              flash={flashing.get(t.id)}
              onClick={onSelect}
              onToggleDone={onToggleDone}
              onCycleStatus={onCycleStatus}
            />
          ))}
          {empty ? (
            <div
              className={cn(
                "flex h-24 items-center justify-center rounded-lg border border-dashed text-[12px] transition-colors duration-200",
                highlighted
                  ? "border-accent/60 bg-accent-soft/40 text-accent-ink"
                  : "border-line-strong text-muted",
              )}
            >
              Drop tasks here
            </div>
          ) : null}
        </div>
      </SortableContext>
    </section>
  );
}

function SortableCard({
  task,
  selected,
  dragging,
  flash,
  onClick,
  onToggleDone,
  onCycleStatus,
}: {
  task: Task;
  selected: boolean;
  dragging: boolean;
  flash?: number;
  onClick: (id: string) => void;
  onToggleDone: (id: string) => void;
  onCycleStatus: (id: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    data: { taskId: task.id },
  });
  // Keep status checkbox clicks from starting a card drag.
  const onDragPointerDown = listeners?.onPointerDown as ((e: React.PointerEvent) => void) | undefined;
  const safeListeners = onDragPointerDown
    ? {
        ...listeners,
        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
          if ((e.target as HTMLElement).closest("button")) return;
          onDragPointerDown(e);
        },
      }
    : listeners;
  return (
    <div
      ref={setNodeRef}
      data-flip-layer
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...safeListeners}
    >
      <Card
        task={task}
        selected={selected}
        dragging={isDragging || dragging}
        flash={flash}
        onClick={onClick}
        onToggleDone={onToggleDone}
        onCycleStatus={onCycleStatus}
      />
    </div>
  );
}

function Card({
  task,
  selected,
  dragging,
  flash,
  onClick,
  onToggleDone,
  onCycleStatus,
  overlay,
}: {
  task: Task;
  selected: boolean;
  dragging?: boolean;
  flash?: number;
  onClick: (id: string) => void;
  onToggleDone: (id: string) => void;
  onCycleStatus: (id: string) => void;
  overlay?: boolean;
}) {
  const parent = useTask(task.parentId);
  const progress = useChildProgress(task.id);
  const done = task.status === "done";
  return (
    // biome-ignore lint/a11y/useSemanticElements: card contains an interactive TaskCheckbox button so cannot be a <button>
    <div
      role="button"
      tabIndex={overlay ? -1 : 0}
      data-flip={overlay ? undefined : task.id}
      data-task-select={overlay ? undefined : task.id}
      onClick={() => onClick(task.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick(task.id);
        }
      }}
      className={cn(
        "focus-ring group relative flex w-full cursor-pointer flex-col items-stretch gap-1.5 overflow-hidden rounded-lg border bg-bg p-2.5 text-left shadow-sm transition-[transform,box-shadow,border-color,background-color,opacity] duration-180 ease-[cubic-bezier(0.22,1,0.36,1)]",
        !overlay &&
          !dragging &&
          "hover:-translate-y-px hover:border-line-strong hover:shadow-pop active:translate-y-0 active:scale-[0.99]",
        selected ? "border-accent ring-1 ring-accent/30" : "border-line",
        dragging && !overlay && "opacity-35 shadow-none",
        overlay && "w-[248px] rotate-[1.5deg] scale-[1.03] border-accent/40 shadow-dialog",
      )}
    >
      {flash ? (
        <span
          key={flash}
          aria-hidden
          className="pointer-events-none absolute inset-0 animate-row-flash rounded-lg border-l-2 border-accent bg-accent-soft opacity-0"
        />
      ) : null}
      <div className="flex items-start gap-2">
        {overlay ? (
          <StatusIcon status={task.status} size="sm" className="mt-0.5" />
        ) : (
          <TaskCheckbox
            status={task.status}
            size="sm"
            className="mt-0.5"
            onToggle={() => onToggleDone(task.id)}
            onCycle={() => onCycleStatus(task.id)}
          />
        )}
        <span
          className={cn(
            "clamp-2 line-clamp-2 flex-1 text-[13px] leading-snug text-ink transition-colors duration-200",
            done && "text-muted line-through",
          )}
        >
          {task.title}
        </span>
      </div>
      {parent ? (
        <div className="truncate pl-5 text-[11px] text-muted" title={parent.title}>
          ↳ {parent.title}
        </div>
      ) : null}
      <div className="flex min-h-[20px] items-center gap-1.5 pl-5 text-[11px] text-ink-2">
        {progress.total > 0 ? (
          <span
            className="inline-flex items-center gap-1"
            title={`${progress.done} of ${progress.total} subtasks done`}
          >
            <span className="h-1.5 w-12 overflow-hidden rounded-full bg-active">
              <span
                className="block h-full rounded-full bg-accent transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                style={{ width: `${(progress.done / progress.total) * 100}%` }}
              />
            </span>
            <span className="tnum">
              {progress.done}/{progress.total}
            </span>
          </span>
        ) : null}
        <DateChip date={task.dueDate} status={task.status} />
        <PriorityFlag priority={task.priority} className="ml-auto" />
      </div>
    </div>
  );
}
