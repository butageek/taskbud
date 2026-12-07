import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import { ChevronDown, ChevronRight, GripVertical, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useLayoutEffect, useRef } from "react";
import { DateChip } from "../components/DateChip";
import { InlineTitle } from "../components/InlineTitle";
import { PriorityFlag, TaskCheckbox } from "../components/StatusIcon";
import {
  DropdownContent,
  DropdownItem,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownSeparator,
} from "../components/ui/dropdown-menu";
import { formatMinutes } from "../lib/dates";
import type { TreeRow } from "../lib/types";
import { cn } from "../lib/utils";
import { useChildProgress } from "../store/selectors";

export type DropPos = "before" | "after" | "child" | null;

export interface RowActions {
  select: (id: string) => void;
  startEdit: (id: string, initial?: string) => void;
  commitEdit: (id: string, title: string, viaKey: "enter" | "blur" | "shift-enter" | "escape") => void;
  toggleDone: (id: string) => void;
  cycleStatus: (id: string) => void;
  toggleCollapse: (id: string) => void;
  addChild: (id: string) => void;
  addBelow: (id: string) => void;
  indent: (id: string) => void;
  outdent: (id: string) => void;
  remove: (id: string) => void;
  duplicate: (id: string) => void;
}

interface TaskRowProps {
  row: TreeRow;
  isDraft?: boolean;
  draftInitial?: string;
  selected: boolean;
  focused: boolean;
  dimmed: boolean;
  editing: boolean;
  editInitial: string;
  dropPos: DropPos;
  dragging: boolean;
  truncateTitle: boolean;
  overlay?: boolean;
  actions: RowActions;
  onRowKeyDown: (row: TreeRow, e: ReactKeyboardEvent<HTMLDivElement>) => void;
  onDraftCommit: (
    value: string,
    viaKey: "enter" | "blur" | "escape" | "tab" | "shift-tab" | "backspace-empty",
  ) => void;
  measureRef?: (el: HTMLElement | null) => void;
  setDropRef?: (el: HTMLElement | null) => void;
  registerRowRef?: (id: string, el: HTMLElement | null) => void;
  dragListeners?: DraggableSyntheticListeners;
  setDragRef?: (el: HTMLElement | null) => void;
  isDraggingHandle?: boolean;
}

const INDENT = 20;
const BASE = 8;

export const TaskRow = ({
  row,
  isDraft = false,
  draftInitial = "",
  selected,
  focused,
  dimmed,
  editing,
  editInitial,
  dropPos,
  dragging,
  truncateTitle,
  overlay = false,
  actions,
  onRowKeyDown,
  onDraftCommit,
  measureRef,
  setDropRef,
  registerRowRef,
  dragListeners,
  setDragRef,
  isDraggingHandle,
}: TaskRowProps) => {
  const task = row.task;
  const progress = useChildProgress(isDraft ? null : task.id);
  const done = task.status === "done";
  const padLeft = BASE + row.depth * INDENT;
  const editRef = useRef<HTMLDivElement>(null);

  // Keep the caret visible at the end while typing in an existing row.
  useLayoutEffect(() => {
    if (!editing) return;
    const el = editRef.current?.querySelector("textarea");
    if (el && !overlay) {
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
  }, [editing, overlay]);

  const commit = useCallback(
    (value: string, reason: "enter" | "blur" | "escape") => {
      if (isDraft) onDraftCommit(value, reason);
      else actions.commitEdit(task.id, value, reason);
    },
    [actions, isDraft, onDraftCommit, task.id],
  );

  const isEditing = editing || isDraft;

  // The whole row drags, but controls keep their own pointer behaviour (click a
  // checkbox, collapse, open a menu) — a drag only starts from the row itself.
  const onDragPointerDown = dragListeners?.onPointerDown as ((e: React.PointerEvent) => void) | undefined;
  const dragProps = onDragPointerDown
    ? {
        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
          if ((e.target as HTMLElement).closest("button, input, textarea, [role='checkbox']")) return;
          onDragPointerDown(e);
        },
      }
    : {};

  const body = (
    <div
      ref={setDragRef}
      {...dragProps}
      className={cn(
        "group/row relative flex min-h-[34px] w-full items-center gap-1.5 rounded-md pr-2 transition-colors",
        selected && !overlay && "bg-active",
        !selected && !overlay && "hover:bg-hover",
        dragging && "opacity-30",
        dropPos === "child" && "bg-accent-soft",
      )}
      style={{ paddingLeft: padLeft }}
    >
      {/* indent guides */}
      {Array.from({ length: row.depth }).map((_, i) => (
        <span
          key={i}
          className="pointer-events-none absolute inset-y-1 w-px bg-line"
          style={{ left: BASE + 6 + i * INDENT + 7 }}
        />
      ))}
      {dropPos === "before" ? (
        <span className="absolute inset-x-2 top-0 h-0.5 rounded-full bg-accent" />
      ) : null}
      {dropPos === "after" ? (
        <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent" />
      ) : null}
      {dropPos === "child" ? (
        <span className="absolute inset-y-0.5 left-0 w-0.5 rounded-full bg-accent" />
      ) : null}

      {/* drag handle: the affordance; the whole row above is draggable */}
      {!isDraft && !isEditing && (
        <span
          className={cn(
            "-ml-5 flex size-5 cursor-grab items-center justify-center rounded text-faint hover:text-ink-2 active:cursor-grabbing",
            selected || focused || isDraggingHandle ? "opacity-100" : "opacity-0 group-hover/row:opacity-100",
          )}
          aria-hidden
        >
          <GripVertical className="size-3.5 -scale-x-100" />
        </span>
      )}

      {/* caret */}
      {row.hasChildren ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            actions.toggleCollapse(task.id);
          }}
          className="focus-ring flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted hover:bg-active hover:text-ink"
          aria-label="Toggle subtasks"
        >
          {row.expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </button>
      ) : (
        <span className="size-5 shrink-0" />
      )}

      {/* checkbox */}
      {!isDraft ? (
        <TaskCheckbox
          status={task.status}
          onToggle={() => actions.toggleDone(task.id)}
          onCycle={() => actions.cycleStatus(task.id)}
        />
      ) : (
        <span className="flex size-[18px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-line-strong" />
      )}

      {/* title */}
      <div
        ref={editRef}
        className={cn("min-w-0 flex-1", dimmed && !done && "text-ink-2")}
        onClick={(e) => {
          if (isEditing) return;
          e.stopPropagation();
          actions.select(task.id);
          if (!isDraft) actions.startEdit(task.id);
        }}
      >
        {isEditing ? (
          <InlineTitle
            defaultValue={isDraft ? draftInitial : editInitial || task.title}
            onCommit={(v, reason) => {
              if (reason === "enter") return; // handled by onEnter
              commit(v, reason);
            }}
            onEnter={(v) => commit(v, "enter")}
            onSpecialKey={(e) => {
              if (!isDraft) return false;
              const value = (e.currentTarget as HTMLTextAreaElement).value;
              if (e.key === "Tab") {
                onDraftCommit(value, e.shiftKey ? "shift-tab" : "tab");
                return true;
              }
              if (e.key === "Backspace" && value === "") {
                onDraftCommit("", "backspace-empty");
                return true;
              }
              return false;
            }}
            className={cn(
              "text-[13.5px] leading-[1.4]",
              done && "text-muted line-through",
              overlay && "text-ink",
            )}
            placeholder={isDraft ? "Type a task…" : undefined}
          />
        ) : (
          <span
            title={truncateTitle ? task.title : undefined}
            className={cn(
              "block text-[13.5px] leading-[1.4]",
              truncateTitle ? "truncate" : "whitespace-pre-wrap break-words",
              done && "text-muted line-through",
            )}
          >
            {task.title || <span className="text-muted">Untitled</span>}
          </span>
        )}
      </div>

      {/* meta */}
      {!isEditing && (
        <div className="flex shrink-0 items-center gap-1.5 pr-1">
          {progress.total > 0 ? (
            <span
              className="tnum inline-flex h-[18px] items-center rounded bg-muted-bg px-1.5 text-[11px] font-medium text-ink-2"
              title={`${progress.done} of ${progress.total} subtasks done`}
            >
              {progress.done}/{progress.total}
            </span>
          ) : null}
          {task.estimateMinutes ? (
            <span className="tnum text-[11px] text-muted" title="Estimate">
              {formatMinutes(task.estimateMinutes)}
            </span>
          ) : null}
          <DateChip date={task.dueDate} status={task.status} />
          <PriorityFlag priority={task.priority} className="ml-0.5" />
        </div>
      )}

      {/* hover actions */}
      {!isEditing && !overlay && (
        <div
          className={cn(
            "flex shrink-0 items-center gap-0.5",
            "opacity-0 group-hover/row:opacity-100",
            isDraggingHandle && "opacity-100",
          )}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              actions.addChild(task.id);
            }}
            className="focus-ring flex size-6 items-center justify-center rounded text-muted hover:bg-active hover:text-ink"
            aria-label="Add subtask (Shift+Enter)"
            title="Add subtask · Shift+Enter"
          >
            <Plus className="size-3.5" />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                onClick={(e) => e.stopPropagation()}
                className="focus-ring flex size-6 items-center justify-center rounded text-muted hover:bg-active hover:text-ink data-[state=open]:bg-active data-[state=open]:text-ink"
                aria-label="Task actions"
              >
                <MoreHorizontal className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownContent align="end" onClick={(e) => e.stopPropagation()}>
              <DropdownItem onSelect={() => actions.addBelow(task.id)}>Add task below</DropdownItem>
              <DropdownItem onSelect={() => actions.addChild(task.id)}>Add subtask</DropdownItem>
              <DropdownItem onSelect={() => actions.indent(task.id)}>Indent</DropdownItem>
              <DropdownItem onSelect={() => actions.outdent(task.id)} disabled={row.depth === 0}>
                Outdent
              </DropdownItem>
              <DropdownSeparator />
              <DropdownItem onSelect={() => actions.duplicate(task.id)}>Duplicate</DropdownItem>
              <DropdownSeparator />
              <DropdownItem danger onSelect={() => actions.remove(task.id)}>
                <Trash2 className="size-3.5" />
                Delete
              </DropdownItem>
            </DropdownContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  );

  if (overlay) {
    return <div className="w-[760px] rounded-md border border-line bg-bg py-0.5 shadow-pop">{body}</div>;
  }

  return (
    <div
      ref={(el) => {
        measureRef?.(el);
        setDropRef?.(el);
        registerRowRef?.(task.id, el);
      }}
      data-row-id={task.id}
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        actions.select(task.id);
      }}
      onKeyDown={(e) => onRowKeyDown(row, e)}
      className={cn("outline-none", focused && "rounded-md ring-1 ring-inset ring-accent/50")}
    >
      {body}
    </div>
  );
};
