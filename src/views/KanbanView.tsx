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
import { PriorityFlag, StatusIcon } from "../components/StatusIcon";
import { toast } from "../components/Toaster";
import { useFlip } from "../lib/flip";
import { STATUS_LABEL, STATUSES, type Status, type Task } from "../lib/types";
import { cn } from "../lib/utils";
import { useBoardTasks, useChildProgress, useTask } from "../store/selectors";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";

const COLUMN_W = 280;
/** How long a moved card keeps its post-move highlight. */
const FLASH_MS = 1800;

export function KanbanView() {
  const tasks = useBoardTasks();
  const update = useTasks((s) => s.update);
  const move = useTasks((s) => s.move);
  const byId = useTasks((s) => s.byId);
  const select = useUi((s) => s.select);
  const setPrefs = useUi((s) => s.setPrefs);
  const selectedId = useUi((s) => s.selectedId);
  const showSubtasksOnBoard = useUi((s) => s.showSubtasksOnBoard);
  const [activeId, setActiveId] = useState<string | null>(null);
  const startColumn = useRef<Status | null>(null);
  const lastColumn = useRef<Status | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const [dragSettling, setDragSettling] = useState(false);
  const settleTimer = useRef<number | null>(null);
  const [flashing, setFlashing] = useState<Map<string, number>>(new Map());
  const flashNonce = useRef(0);
  const flashTimers = useRef(new Map<string, number>());
  const previousStatus = useRef(new Map(tasks.map((t) => [t.id, t.status])));

  // Cards carry their column in the key: a status change re-parents the card
  // into another column, which is exactly the move worth animating.
  const flipKey = useMemo(() => tasks.map((t) => `${t.status}:${t.id}`).join("|"), [tasks]);
  // dnd-kit owns card transforms while a drag is live; only replay layout
  // changes made outside a drag (status select, detail pane). Keep FLIP off
  // for one sortable transition after the drop, then take a fresh baseline.
  useFlip(boardRef, flipKey, !activeId && !dragSettling);

  useEffect(
    () => () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
      for (const t of flashTimers.current.values()) window.clearTimeout(t);
    },
    [],
  );

  // A card that changes column should keep a highlight after it lands. During
  // a drag the overlay is the feedback, so only baseline the new statuses.
  useEffect(() => {
    const next = new Map(tasks.map((t) => [t.id, t.status]));
    if (activeId) {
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
  }, [tasks, activeId, byId]);

  const settleFlip = () => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    setDragSettling(true);
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      setDragSettling(false);
    }, 260);
  };

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const columnOf = (id: string | null): Status | null => (id ? (byId[id]?.status ?? null) : null);
  const isColumn = (id: string) => (STATUSES as readonly string[]).includes(id);

  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id);
    const col = columnOf(id);
    if (settleTimer.current !== null) {
      window.clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
    setDragSettling(false);
    setActiveId(id);
    startColumn.current = col;
    lastColumn.current = col;
  };

  const onDragOver = (e: DragOverEvent) => {
    if (!activeId || !e.over) return;
    const overId = String(e.over.id);
    const targetStatus: Status | null = isColumn(overId) ? (overId as Status) : columnOf(overId);
    if (!targetStatus) return;
    if (lastColumn.current === targetStatus) return;
    const task = byId[activeId];
    if (!task || task.status === targetStatus) return;
    lastColumn.current = targetStatus;
    void update(activeId, { status: targetStatus }).catch((err) =>
      toast.error("Couldn't update status", { description: String(err) }),
    );
  };

  const onDragCancel = () => {
    const src = activeId;
    const orig = startColumn.current;
    setActiveId(null);
    settleFlip();
    startColumn.current = null;
    lastColumn.current = null;
    if (src && orig && byId[src]?.status !== orig) {
      void update(src, { status: orig }).catch(() => {});
    }
  };

  const onDragEnd = (e: DragEndEvent) => {
    const src = activeId;
    setActiveId(null);
    settleFlip();
    startColumn.current = null;
    lastColumn.current = null;
    if (!src || !e.over) return;
    const task = byId[src];
    if (!task) return;
    const overId = String(e.over.id);
    if (isColumn(overId)) {
      // dropped on empty column space: status already applied on dragOver
      if (task.status !== overId) {
        void update(src, { status: overId as Status }).catch((err) =>
          toast.error("Couldn't update status", { description: String(err) }),
        );
      }
      return;
    }
    const over = byId[overId];
    if (!over) return;
    if (over.parentId === task.parentId) {
      // reorder among siblings to mirror the visual order
      const sibs = tasks
        .filter((t) => t.parentId === task.parentId && t.status === task.status)
        .map((t) => t.id);
      const oldIndex = sibs.indexOf(src);
      const newIndex = sibs.indexOf(overId);
      if (oldIndex >= 0 && newIndex >= 0 && oldIndex !== newIndex) {
        const afterId = newIndex > oldIndex ? overId : (sibs[newIndex - 1] ?? null);
        void move({ id: src, newParentId: task.parentId, afterId, beforeId: afterId ? null : overId }).catch(
          (err) => toast.error("Couldn't reorder task", { description: String(err) }),
        );
      }
    }
  };

  const activeTask = activeId ? byId[activeId] : undefined;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
    >
      <div ref={boardRef} className="h-full overflow-x-auto overflow-y-hidden">
        <div className="flex h-full min-w-max items-stretch gap-4 px-6 py-4">
          {STATUSES.map((status) => (
            <Column
              key={status}
              status={status}
              tasks={tasks.filter((t) => t.status === status)}
              flashing={flashing}
              activeId={activeId}
              selectedId={selectedId}
              onSelect={select}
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
      <DragOverlay dropAnimation={{ duration: 160 }}>
        {activeTask ? <Card task={activeTask} overlay selected={false} onClick={() => {}} /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function Column({
  status,
  tasks,
  flashing,
  activeId,
  selectedId,
  onSelect,
  onAdd,
}: {
  status: Status;
  tasks: Task[];
  flashing: Map<string, number>;
  activeId: string | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
}) {
  const { setNodeRef } = useDroppable({ id: status, data: { column: true } });
  const empty = tasks.length === 0;
  return (
    <section ref={setNodeRef} className="flex shrink-0 flex-col rounded-xl" style={{ width: COLUMN_W }}>
      <header className="flex h-9 items-center gap-2 px-1">
        <StatusIcon status={status} size="sm" />
        <span className="text-[13px] font-semibold text-ink">{STATUS_LABEL[status]}</span>
        <AnimatedCount value={tasks.length} className="tnum text-[11px] text-muted" />
        <button
          type="button"
          onClick={onAdd}
          className="focus-ring ml-auto flex size-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-ink"
          aria-label={`Add task in ${STATUS_LABEL[status]}`}
          title="Add task"
        >
          <Plus className="size-4" />
        </button>
      </header>
      <SortableContext items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <div
          className={cn(
            "flex min-h-[120px] flex-1 flex-col gap-2 overflow-y-auto rounded-xl p-2",
            status === "done" ? "bg-sidebar" : "bg-muted-bg",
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
            />
          ))}
          {empty ? (
            <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-line-strong text-[12px] text-muted">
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
}: {
  task: Task;
  selected: boolean;
  dragging: boolean;
  flash?: number;
  onClick: (id: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    data: { taskId: task.id },
  });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
    >
      <Card
        task={task}
        selected={selected}
        dragging={isDragging || dragging}
        flash={flash}
        onClick={onClick}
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
  overlay,
}: {
  task: Task;
  selected: boolean;
  dragging?: boolean;
  flash?: number;
  onClick: (id: string) => void;
  overlay?: boolean;
}) {
  const parent = useTask(task.parentId);
  const progress = useChildProgress(task.id);
  const done = task.status === "done";
  return (
    <button
      type="button"
      data-flip={overlay ? undefined : task.id}
      onClick={() => onClick(task.id)}
      className={cn(
        "focus-ring group relative flex w-full flex-col items-stretch gap-1.5 overflow-hidden rounded-lg border bg-bg p-2.5 text-left shadow-sm transition-shadow hover:shadow-pop",
        selected ? "border-accent ring-1 ring-accent/30" : "border-line",
        dragging && "rotate-[1.5deg] opacity-80 shadow-pop",
        overlay && "w-[248px] shadow-pop",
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
        <StatusIcon status={task.status} size="sm" className="mt-0.5" />
        <span
          className={cn(
            "clamp-2 line-clamp-2 flex-1 text-[13px] leading-snug text-ink",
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
                className="block h-full rounded-full bg-accent transition-[width] duration-300"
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
    </button>
  );
}
