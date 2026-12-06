import { CornerUpLeft, Plus, Sparkles, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDue, formatMinutes, formatTimestamp, parseMinutes } from "../lib/dates";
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
import { DateChip } from "./DateChip";
import { DatePicker } from "./DatePicker";
import { InlineTitle } from "./InlineTitle";
import { PriorityFlag, StatusIcon, TaskCheckbox } from "./StatusIcon";
import { toast } from "./Toaster";
import { Button, IconButton } from "./ui/button";
import { Input, Textarea } from "./ui/input";
import { Select, SelectContent, SelectCustomItem, SelectTrigger, SelectValue } from "./ui/select";
import { Tooltip } from "./ui/tooltip";

export function DetailPanel() {
  const selectedId = useUi((s) => s.selectedId);
  const task = useTask(selectedId);
  const closeDetail = useUi((s) => s.closeDetail);
  const select = useUi((s) => s.select);
  const openBreakdown = useUi((s) => s.openBreakdown);
  const update = useTasks((s) => s.update);
  const remove = useTasks((s) => s.remove);
  const byId = useTasks((s) => s.byId);
  const childrenOf = useTasks((s) => s.children);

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

  useEffect(() => {
    if (!task && selectedId) closeDetail();
  }, [task, selectedId, closeDetail]);

  if (!task) return null;

  const kids = childrenOf[task.id] ?? [];
  const onDelete = () => {
    if (kids.length > 0) {
      useUi.setState({ deleteRequest: task.id });
      return;
    }
    void remove(task.id).then(() => {
      toast("Deleted", { description: task.title });
    });
  };

  return (
    <aside className="flex w-[360px] shrink-0 flex-col border-l border-line bg-bg animate-slide-in-right">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 px-1 text-[12px] text-ink-2">
          {crumbs.length === 0 ? <span className="truncate text-muted">Top level</span> : null}
          {crumbs.slice(-2).map((c, i) => (
            <span key={c.id} className="flex min-w-0 items-center gap-1">
              {i > 0 ? <span className="text-faint">/</span> : null}
              <button
                type="button"
                onClick={() => select(c.id)}
                className="focus-ring truncate rounded px-1 hover:bg-hover hover:text-ink"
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

      <div className="flex-1 overflow-y-auto px-4 pb-4 pt-4">
        <div key={`${task.id}-title`} className="flex items-start gap-2.5">
          <TaskCheckbox
            status={task.status}
            size="lg"
            className="mt-1"
            onToggle={() => void update(task.id, { status: task.status === "done" ? "todo" : "done" })}
            onCycle={() => {}}
          />
          <InlineTitle
            autoFocus={false}
            defaultValue={task.title}
            placeholder="Untitled"
            className={cn(
              "text-[17px] font-semibold leading-snug",
              task.status === "done" && "text-muted line-through",
            )}
            onCommit={(v, reason) => {
              if (reason === "escape") return;
              const t = v.trim();
              if (t && t !== task.title) void update(task.id, { title: t });
              else if (!t) void update(task.id, { title: "Untitled" });
            }}
          />
        </div>

        <div className="mt-4 grid grid-cols-[88px_1fr] gap-y-2.5 text-[12.5px]">
          <span className="text-ink-2">Status</span>
          <Select value={task.status} onValueChange={(v) => void update(task.id, { status: v as Status })}>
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
          <DatePicker value={task.dueDate} onChange={(iso) => void update(task.id, { dueDate: iso })}>
            <button
              type="button"
              className={cn(
                "focus-ring h-7 w-fit rounded-md px-2 text-[12.5px]",
                task.dueDate ? "bg-muted-bg text-ink hover:bg-active" : "text-muted hover:bg-hover",
              )}
            >
              {task.dueDate ? formatDue(task.dueDate) : "Add date"}
            </button>
          </DatePicker>

          <span className="text-ink-2">Start date</span>
          <DatePicker value={task.startDate} onChange={(iso) => void update(task.id, { startDate: iso })}>
            <button
              type="button"
              className={cn(
                "focus-ring h-7 w-fit rounded-md px-2 text-[12.5px]",
                task.startDate ? "bg-muted-bg text-ink hover:bg-active" : "text-muted hover:bg-hover",
              )}
            >
              {task.startDate ? formatDue(task.startDate) : "Add date"}
            </button>
          </DatePicker>

          <span className="text-ink-2">Estimate</span>
          <EstimateInput
            value={task.estimateMinutes}
            onCommit={(m) => void update(task.id, { estimateMinutes: m })}
          />
        </div>

        <section className="mt-5">
          <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted">Notes</div>
          <Textarea
            key={`${task.id}-notes`}
            defaultValue={task.notes}
            placeholder="Add notes…"
            className="autogrow min-h-[60px] border-transparent bg-transparent px-0 py-1 text-[13px] focus:bg-input focus:px-2"
            onBlur={(e) => {
              if (e.currentTarget.value !== task.notes)
                void update(task.id, { notes: e.currentTarget.value });
            }}
          />
        </section>

        <Subtasks task={task} onBreakdown={() => openBreakdown(task.id, task.title)} />
      </div>

      <footer className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2 text-[11px] text-muted">
        <span className="tnum">Created {formatTimestamp(task.createdAt)}</span>
        <span className="text-faint">·</span>
        <span className="tnum">Updated {formatTimestamp(task.updatedAt)}</span>
        <Button variant="dangerGhost" size="sm" className="ml-auto h-7" onClick={onDelete}>
          <Trash2 /> Delete
        </Button>
      </footer>
    </aside>
  );
}

function EstimateInput({ value, onCommit }: { value: number | null; onCommit: (m: number | null) => void }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (value ? (formatMinutes(value) ?? "") : "");
  return (
    <Input
      value={shown}
      placeholder="e.g. 1h 30m"
      className="h-7 w-28 text-[12.5px]"
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text === null) return;
        const parsed = parseMinutes(text);
        if (parsed === undefined)
          toast.error("Couldn't read the estimate", { description: "Use something like 45m, 1h 30m or 2h" });
        else if (parsed !== value) onCommit(parsed);
        setText(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
      }}
    />
  );
}

function Subtasks({ task, onBreakdown }: { task: Task; onBreakdown: () => void }) {
  const kids = useChildren(task.id);
  const progress = useChildProgress(task.id);
  const create = useTasks((s) => s.create);
  const update = useTasks((s) => s.update);
  const remove = useTasks((s) => s.remove);
  const select = useUi((s) => s.select);
  const [adding, setAdding] = useState(false);
  const [addKey, setAddKey] = useState(0);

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

  return (
    <section className="mt-5">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Subtasks</span>
        {progress.total > 0 ? (
          <span className="tnum text-[11px] text-muted">
            {progress.done}/{progress.total}
          </span>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-6 text-[11.5px] text-accent-ink hover:bg-accent-soft hover:text-accent-ink"
          onClick={onBreakdown}
        >
          <Sparkles className="size-3" />
          Break down with AI
        </Button>
      </div>
      {progress.total > 0 ? (
        <div className="mb-2 h-1 overflow-hidden rounded-full bg-active">
          <div
            className="h-full rounded-full bg-accent transition-all"
            style={{ width: `${(progress.done / progress.total) * 100}%` }}
          />
        </div>
      ) : null}
      <ul className="-mx-2">
        {kids.map((k) => (
          <li key={k.id} className="group flex items-center gap-2 rounded-md px-2 py-1 hover:bg-hover">
            <TaskCheckbox
              status={k.status}
              size="sm"
              onToggle={() => void update(k.id, { status: k.status === "done" ? "todo" : "done" })}
              onCycle={() =>
                void update(k.id, {
                  status: k.status === "done" ? "todo" : k.status === "todo" ? "inProgress" : "done",
                })
              }
            />
            <button
              type="button"
              className={cn(
                "min-w-0 flex-1 truncate text-left text-[13px]",
                k.status === "done" && "text-muted line-through",
              )}
              onClick={() => select(k.id)}
            >
              {k.title}
            </button>
            <DateChip date={k.dueDate} status={k.status} />
            <PriorityFlag priority={k.priority} />
            <button
              type="button"
              className="focus-ring flex size-5 items-center justify-center rounded text-faint opacity-0 hover:bg-active hover:text-danger group-hover:opacity-100"
              aria-label="Delete subtask"
              onClick={() => void remove(k.id)}
            >
              <X className="size-3" />
            </button>
          </li>
        ))}
      </ul>
      {adding ? (
        <div className="mt-1 flex items-center gap-2 rounded-md bg-muted-bg px-2 py-1">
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
          className="focus-ring mt-1 flex h-7 w-full items-center gap-2 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink"
        >
          <Plus className="size-3.5" />
          Add subtask
        </button>
      )}
    </section>
  );
}
