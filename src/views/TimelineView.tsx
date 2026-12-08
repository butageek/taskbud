import { useVirtualizer } from "@tanstack/react-virtual";
import { addDays, format } from "date-fns";
import { ChevronRight } from "lucide-react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DateChip } from "../components/DateChip";
import { SegmentedControl } from "../components/SegmentedControl";
import { TaskCheckbox } from "../components/StatusIcon";
import { toast } from "../components/Toaster";
import { useTodayIso } from "../hooks/useToday";
import { dayDiff, daysInRange, formatDue, fromISO, isWeekend, monthBands, toISO } from "../lib/dates";
import { useFlip } from "../lib/flip";
import type { GanttZoom, Task, TreeRow } from "../lib/types";
import { cn } from "../lib/utils";
import { useVisibleRows } from "../store/selectors";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";

const ROW_H = 34;
const HEADER_H = 48;
const LEFT_W = 320;
const RANGE_BACK = 60;
const RANGE_DAYS = 420;

const ZOOM: Record<GanttZoom, { dayW: number; label: string }> = {
  day: { dayW: 36, label: "Day" },
  week: { dayW: 12, label: "Week" },
  month: { dayW: 4, label: "Month" },
};

interface Range {
  start: string;
  end: string;
}

function computeRanges(
  tasks: Record<string, Task>,
  children: Record<string, string[]>,
): Record<string, Range | null> {
  const memo: Record<string, Range | null> = {};
  const visit = (id: string): Range | null => {
    if (id in memo) return memo[id] as Range | null;
    const t = tasks[id];
    if (!t) return null;
    let r: Range | null = null;
    if (t.startDate || t.dueDate) {
      const a = t.startDate ?? t.dueDate ?? null;
      const b = t.dueDate ?? t.startDate ?? null;
      if (a && b) r = a <= b ? { start: a, end: b } : { start: b, end: a };
    }
    for (const c of children[id] ?? []) {
      const cr = visit(c);
      if (!cr) continue;
      if (!r) r = { ...cr };
      else {
        if (cr.start < r.start) r.start = cr.start;
        if (cr.end > r.end) r.end = cr.end;
      }
    }
    memo[id] = r;
    return r;
  };
  for (const id of Object.keys(tasks)) visit(id);
  return memo;
}

export function TimelineView() {
  const rows = useVisibleRows();
  const byId = useTasks((s) => s.byId);
  const children = useTasks((s) => s.children);
  const update = useTasks((s) => s.update);
  const zoom = useUi((s) => s.ganttZoom);
  const setPrefs = useUi((s) => s.setPrefs);
  const selectedId = useUi((s) => s.selectedId);
  const select = useUi((s) => s.select);
  const toggleCollapsed = useUi((s) => s.toggleCollapsed);

  const scrollRef = useRef<HTMLDivElement>(null);

  const todayIso = useTodayIso();
  const days = useMemo(
    () =>
      daysInRange(
        addDays(fromISO(todayIso) as Date, -RANGE_BACK),
        addDays(fromISO(todayIso) as Date, RANGE_DAYS - RANGE_BACK),
      ),
    [todayIso],
  );
  const rangeStart = days[0]?.iso ?? todayIso;
  const dayW = ZOOM[zoom].dayW;
  const totalW = days.length * dayW;
  const xOf = useCallback((iso: string) => dayDiff(rangeStart, iso) * dayW, [rangeStart, dayW]);

  const ranges = useMemo(() => computeRanges(byId, children), [byId, children]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 12,
    getItemKey: (i) => rows[i]?.task.id ?? i,
  });
  const virtualItems = virtualizer.getVirtualItems();

  const flipKey = useMemo(() => rows.map((r) => `${r.task.id}:${r.depth}`).join("|"), [rows]);
  useFlip(scrollRef, flipKey);

  const scrollToToday = useCallback(
    (smooth: boolean) => {
      const el = scrollRef.current;
      if (!el) return;
      const target = Math.max(0, LEFT_W + xOf(todayIso) - Math.max(160, (el.clientWidth - LEFT_W) / 2.5));
      el.scrollTo({ left: target, behavior: smooth ? "smooth" : "auto" });
    },
    [xOf, todayIso],
  );

  // Center the viewport on today (once) and whenever the zoom changes.
  useEffect(() => {
    scrollToToday(false);
  }, [scrollToToday]);

  const bands = useMemo(() => monthBands(days), [days]);
  const zoomOptions = useMemo(
    () => (Object.keys(ZOOM) as GanttZoom[]).map((z) => ({ id: z, label: ZOOM[z].label })),
    [],
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-4 text-[12px] text-ink-2">
        <span className="font-medium text-ink">Timeline</span>
        <span className="text-muted">· drag a bar to move, drag its ends to resize</span>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => scrollToToday(true)}
            className="focus-ring h-7 cursor-pointer rounded-md border border-line bg-bg px-2 text-[11.5px] font-medium text-ink-2 transition-[color,background-color,border-color,transform] duration-150 hover:border-line-strong hover:bg-hover hover:text-ink active:scale-[0.97]"
          >
            Today
          </button>
          <SegmentedControl
            value={zoom}
            options={zoomOptions}
            onChange={(z) => setPrefs({ ganttZoom: z })}
            ariaLabel="Timeline zoom"
            className="rounded-md"
            buttonClassName="h-6 px-2 text-[11.5px]"
          />
        </div>
      </div>
      <div ref={scrollRef} className="relative flex-1 overflow-auto">
        <div
          className="relative"
          style={{ width: LEFT_W + totalW, height: HEADER_H + virtualizer.getTotalSize() }}
        >
          {/* header */}
          <div className="sticky top-0 z-20 flex" style={{ height: HEADER_H, width: LEFT_W + totalW }}>
            <div
              className="sticky left-0 z-30 flex shrink-0 items-center border-b border-r border-line bg-sidebar px-3 text-[11px] font-medium uppercase tracking-wide text-muted"
              style={{ width: LEFT_W }}
            >
              Task
            </div>
            <div className="relative flex-1 border-b border-line bg-sidebar">
              {bands.map((b) => {
                const start = days[b.start];
                if (!start) return null;
                const x = b.start * dayW;
                return (
                  <div
                    key={`${b.label}-${b.start}`}
                    className="absolute inset-y-0 flex items-center border-l border-line px-2 text-[11px] font-semibold text-ink-2"
                    style={{ left: x, width: b.span * dayW }}
                  >
                    <span className="truncate">{b.label}</span>
                  </div>
                );
              })}
              {zoom !== "month" &&
                days.map((c, i) => {
                  const showLabel = zoom === "day" || c.date.getDay() === 1 || i === 0;
                  return (
                    <div
                      key={c.iso}
                      className={cn(
                        "absolute bottom-0 flex items-start justify-center pt-3 text-[10px] tnum",
                        isWeekend(c.date) ? "text-faint" : "text-muted",
                        c.iso === todayIso && "font-semibold text-accent-ink",
                      )}
                      style={{ left: i * dayW, width: dayW }}
                    >
                      {showLabel ? (zoom === "day" ? format(c.date, "EEE d") : format(c.date, "d")) : null}
                    </div>
                  );
                })}
            </div>
          </div>

          {/* column backgrounds + today line (behind rows) */}
          <div className="absolute inset-0" style={{ left: LEFT_W, top: HEADER_H }}>
            {days.map((c, i) =>
              isWeekend(c.date) ? (
                <div
                  key={c.iso}
                  className="absolute inset-y-0 bg-muted-bg/70"
                  style={{ left: i * dayW, width: dayW }}
                />
              ) : null,
            )}
            {bands.map((b) => (
              <div
                key={`grid-${b.start}`}
                className="absolute inset-y-0 w-px bg-line"
                style={{ left: b.start * dayW }}
              />
            ))}
            <div className="absolute inset-y-0 w-px bg-accent" style={{ left: xOf(todayIso) + dayW / 2 }}>
              <span className="absolute -top-0 left-1.5 rounded-b bg-accent px-1 text-[9px] font-semibold text-white">
                Today
              </span>
            </div>
          </div>

          {/* rows */}
          <div style={{ transform: `translateY(${HEADER_H}px)` }}>
            {virtualItems.map((vi) => {
              const row = rows[vi.index];
              if (!row) return null;
              return (
                <TimelineRow
                  key={row.task.id}
                  row={row}
                  startY={vi.start}
                  range={ranges[row.task.id] ?? null}
                  dayW={dayW}
                  timelineW={totalW}
                  selected={row.task.id === selectedId}
                  onSelect={select}
                  onToggleCollapse={toggleCollapsed}
                  onChangeDates={(id, patch) =>
                    void update(id, patch).catch((err) =>
                      toast.error("Couldn't update dates", { description: String(err) }),
                    )
                  }
                  onToggleDone={(id) => {
                    const t = byId[id];
                    if (t) {
                      void update(id, { status: t.status === "done" ? "todo" : "done" }).catch((err) =>
                        toast.error("Couldn't update task", { description: String(err) }),
                      );
                    }
                  }}
                  onCycleStatus={(id) => {
                    const t = byId[id];
                    if (t) {
                      const next =
                        t.status === "todo" ? "inProgress" : t.status === "inProgress" ? "done" : "todo";
                      void update(id, { status: next }).catch((err) =>
                        toast.error("Couldn't update task", { description: String(err) }),
                      );
                    }
                  }}
                  xOf={xOf}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

interface TimelineRowProps {
  row: TreeRow;
  startY: number;
  range: Range | null;
  dayW: number;
  timelineW: number;
  selected: boolean;
  onSelect: (id: string) => void;
  onToggleCollapse: (id: string) => void;
  onChangeDates: (id: string, patch: { startDate?: string | null; dueDate?: string | null }) => void;
  onToggleDone: (id: string) => void;
  onCycleStatus: (id: string) => void;
  xOf: (iso: string) => number;
}

const TimelineRow = memo(function TimelineRow(p: TimelineRowProps) {
  const task = p.row.task;
  const done = task.status === "done";
  const own = Boolean(task.startDate || task.dueDate);
  const [preview, setPreview] = useState<Range | null>(null);
  const dragRef = useRef<{ mode: "move" | "start" | "end"; x0: number; r0: Range; moved: boolean } | null>(
    null,
  );

  const bar = preview ?? p.range;
  const barLeft = bar ? p.xOf(bar.start) : 0;
  const barDays = bar ? dayDiff(bar.start, bar.end) + 1 : 0;
  const barWidth = bar ? Math.max(p.dayW - 6, barDays * p.dayW - 4) : 0;

  const onPointerDown = (mode: "move" | "start" | "end") => (e: React.PointerEvent<HTMLDivElement>) => {
    if (!p.range) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { mode, x0: e.clientX, r0: { ...p.range }, moved: false };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const rawDx = e.clientX - d.x0;
    if (Math.abs(rawDx) > 3) d.moved = true;
    const delta = Math.round(rawDx / p.dayW);
    const span = dayDiff(d.r0.start, d.r0.end);
    if (d.mode === "move") {
      const start = toISO(addDays(fromISO(d.r0.start) as Date, delta));
      const end = toISO(addDays(fromISO(d.r0.end) as Date, delta));
      setPreview({ start, end });
    } else if (d.mode === "start") {
      const clamped = Math.min(delta, span);
      const start = toISO(addDays(fromISO(d.r0.start) as Date, clamped));
      setPreview({ start, end: d.r0.end });
    } else {
      const clamped = Math.max(delta, -span);
      const end = toISO(addDays(fromISO(d.r0.end) as Date, clamped));
      setPreview({ start: d.r0.start, end });
    }
  };
  const onPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) {
      setPreview(null);
      return;
    }
    if (!d.moved) {
      setPreview(null);
      p.onSelect(task.id);
      return;
    }
    if (!preview || (preview.start === d.r0.start && preview.end === d.r0.end)) {
      setPreview(null);
      return;
    }
    const patch: { startDate?: string | null; dueDate?: string | null } = {};
    if (task.startDate || task.dueDate) {
      if (d.mode === "move") {
        // Keep single-date tasks (dueDate-only or startDate-only) single-date when moving.
        if (task.startDate && preview.start !== task.startDate) patch.startDate = preview.start;
        if (task.dueDate && preview.end !== task.dueDate) patch.dueDate = preview.end;
      } else {
        if (preview.start !== (task.startDate ?? task.dueDate)) patch.startDate = preview.start;
        if (preview.end !== (task.dueDate ?? task.startDate)) patch.dueDate = preview.end;
      }
    } else {
      // summary bar dragged: put the aggregate range on the parent itself
      patch.startDate = preview.start;
      patch.dueDate = preview.end;
    }
    if (Object.keys(patch).length) p.onChangeDates(task.id, patch);
    setPreview(null);
  };

  const color = done ? "var(--success)" : task.status === "inProgress" ? "var(--warning)" : "var(--accent)";
  const label = bar ? formatDue(bar.start) : null;
  const labelEnd = bar ? formatDue(bar.end) : null;

  return (
    <div
      data-flip-layer
      data-flip={task.id}
      className="absolute left-0 w-full"
      style={{ top: p.startY, height: ROW_H }}
      onClick={() => p.onSelect(task.id)}
    >
      {/* left: task cell */}
      <div
        className={cn(
          "sticky left-0 z-10 flex h-full items-center gap-1.5 border-b border-r border-line bg-bg pr-2 transition-[background-color,padding-left] duration-200",
          p.selected ? "bg-active" : "hover:bg-hover",
        )}
        style={{ width: LEFT_W, paddingLeft: 8 + p.row.depth * 20 }}
      >
        {p.row.hasChildren ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              p.onToggleCollapse(task.id);
            }}
            className="focus-ring flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted transition-colors duration-150 hover:bg-active hover:text-ink"
            aria-label="Toggle subtasks"
          >
            <ChevronRight
              className={cn(
                "size-3.5 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                p.row.expanded && "rotate-90",
              )}
            />
          </button>
        ) : (
          <span className="size-5 shrink-0" />
        )}
        <TaskCheckbox
          status={task.status}
          onToggle={() => p.onToggleDone(task.id)}
          onCycle={() => p.onCycleStatus(task.id)}
        />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[12.5px] transition-colors duration-200",
            done && "text-muted line-through",
          )}
        >
          {task.title || "Untitled"}
        </span>
        {bar ? <DateChip date={bar.end} status={task.status} /> : null}
      </div>

      {/* right: bar */}
      <div className="absolute inset-y-0" style={{ left: LEFT_W, width: p.timelineW }}>
        {bar ? (
          <div
            className={cn(
              "group/bar absolute inset-y-0 my-1.5 flex",
              own ? "" : "my-3",
              !preview && "transition-[left,width] duration-220 ease-[cubic-bezier(0.22,1,0.36,1)]",
            )}
            style={{ left: barLeft, width: barWidth, zIndex: preview ? 30 : 5 }}
            onPointerDown={onPointerDown("move")}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            {preview && label && labelEnd ? (
              <div className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-md border border-line-strong bg-ink px-1.5 py-0.5 text-[10px] font-medium text-bg shadow-pop animate-chip-in tnum">
                {label === labelEnd ? label : `${label} → ${labelEnd}`}
              </div>
            ) : null}
            {own ? (
              <>
                <div
                  className="w-1.5 cursor-ew-resize rounded-l-md opacity-0 transition-[opacity,background-color] duration-150 group-hover/bar:opacity-100"
                  style={{ backgroundColor: color }}
                  onPointerDown={onPointerDown("start")}
                  title="Resize start"
                />
                <div
                  className={cn(
                    "flex h-full min-w-0 flex-1 items-center justify-center rounded-md px-1 text-[10.5px] font-medium text-white shadow-sm transition-[background-color,box-shadow,transform,filter] duration-200",
                    barDays === 1 ? "rounded-full" : "",
                    preview
                      ? "scale-y-110 shadow-pop brightness-105"
                      : "group-hover/bar:brightness-105 group-hover/bar:shadow-pop",
                  )}
                  style={{ backgroundColor: color, cursor: preview ? "grabbing" : "grab" }}
                  title={label && labelEnd ? `${label} → ${labelEnd}` : undefined}
                >
                  {barWidth > 70 ? (
                    <span className="truncate">{label === labelEnd ? label : `${label} → ${labelEnd}`}</span>
                  ) : null}
                </div>
                <div
                  className="w-1.5 cursor-ew-resize rounded-r-md opacity-0 transition-[opacity,background-color] duration-150 group-hover/bar:opacity-100"
                  style={{ backgroundColor: color }}
                  onPointerDown={onPointerDown("end")}
                  title="Resize end"
                />
              </>
            ) : (
              <div className="relative h-full w-full" title="Summary of subtasks">
                <div
                  className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded-full transition-colors duration-300"
                  style={{ backgroundColor: color }}
                />
                <div
                  className="absolute inset-y-0 left-0 w-1 rounded-l-sm transition-colors duration-300"
                  style={{ backgroundColor: color }}
                />
                <div
                  className="absolute inset-y-0 right-0 w-1 rounded-r-sm transition-colors duration-300"
                  style={{ backgroundColor: color }}
                />
                <div className="absolute inset-0 cursor-grab" />
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
});
