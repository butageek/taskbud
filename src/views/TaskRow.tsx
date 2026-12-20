import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import { ChevronRight, GripVertical, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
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
import type { TreeRow } from "../lib/types";
import { cn } from "../lib/utils";
import { useChildProgress } from "../store/selectors";

export type DropPos = "before" | "after" | "child" | null;

export interface RowActions {
  select: (id: string) => void;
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
  dropPos: DropPos;
  dragging: boolean;
  truncateTitle: boolean;
  /** Nonce for the post-move wash; a new value restarts the animation. */
  flash?: number;
  overlay?: boolean;
  /** Decorative copy for a departure animation: not a drop target or FLIP item. */
  ghost?: boolean;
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
  dropPos,
  dragging,
  truncateTitle,
  flash,
  overlay = false,
  ghost = false,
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
  const mayHaveSubtasks = task.parentId === null;
  const canIndent = mayHaveSubtasks && progress.total === 0;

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
        "group/row relative flex min-h-[34px] w-full items-center gap-1.5 rounded-md pr-2 transition-[background-color,padding-left,opacity] duration-220 ease-[cubic-bezier(0.22,1,0.36,1)]",
        selected && !overlay && "bg-active",
        !selected && !overlay && "hover:bg-hover",
        dragging && "opacity-30",
        dropPos === "child" && "bg-accent-soft",
      )}
      style={{ paddingLeft: padLeft }}
    >
      {flash ? (
        <span
          key={flash}
          aria-hidden
          className="pointer-events-none absolute inset-0 animate-row-flash rounded-md border-l-2 border-accent bg-accent-soft opacity-0"
        />
      ) : null}
      {/* indent guides */}
      {Array.from({ length: row.depth }, (_, level) => (
        <span
          key={`guide-${level}`}
          className="pointer-events-none absolute inset-y-1 w-px animate-fade-in bg-line transition-[left] duration-220 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{ left: BASE + 6 + level * INDENT + 7 }}
        />
      ))}
      {dropPos === "before" ? (
        <span
          aria-hidden
          className="pointer-events-none absolute right-2 top-0 z-10 flex -translate-y-1/2 items-center animate-drop-line"
          style={{ left: Math.max(8, padLeft - 4) }}
        >
          <span className="size-1.5 shrink-0 rounded-full bg-accent" />
          <span className="h-0.5 flex-1 rounded-full bg-accent" />
        </span>
      ) : null}
      {dropPos === "after" ? (
        <span
          aria-hidden
          className="pointer-events-none absolute bottom-0 right-2 z-10 flex translate-y-1/2 items-center animate-drop-line"
          style={{ left: Math.max(8, padLeft - 4) }}
        >
          <span className="size-1.5 shrink-0 rounded-full bg-accent" />
          <span className="h-0.5 flex-1 rounded-full bg-accent" />
        </span>
      ) : null}
      {dropPos === "child" ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0.5 left-0 w-0.5 rounded-full bg-accent animate-fade-in"
        />
      ) : null}

      {/* drag handle: the affordance; the whole row above is draggable */}
      {!isDraft && (
        <span
          className={cn(
            "-ml-5 flex size-5 cursor-grab items-center justify-center rounded text-faint transition-[opacity,color] duration-150 hover:text-ink-2 active:cursor-grabbing",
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
          className="focus-ring flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted transition-colors duration-150 hover:bg-active hover:text-ink"
          aria-label="Toggle subtasks"
        >
          <ChevronRight
            className={cn(
              "size-3.5 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
              row.expanded && "rotate-90",
            )}
          />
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
        className={cn("min-w-0 flex-1", dimmed && !done && "text-ink-2")}
        onClick={(e) => {
          // Existing tasks open the detail pane; the draft keeps its editor.
          e.stopPropagation();
          if (!isDraft) actions.select(task.id);
        }}
      >
        {isDraft ? (
          <InlineTitle
            defaultValue={draftInitial}
            onCommit={(v, reason) => {
              if (reason === "enter") return; // handled by onEnter
              onDraftCommit(v, reason);
            }}
            onEnter={(v) => onDraftCommit(v, "enter")}
            onSpecialKey={(e) => {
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
              truncateTitle &&
                "h-[19px] overflow-x-auto overflow-y-hidden whitespace-nowrap [scrollbar-width:none]",
              done && "text-muted line-through",
              overlay && "text-ink",
            )}
            placeholder="Type a task…"
          />
        ) : (
          <span
            title={task.title}
            className={cn(
              "block truncate text-[13.5px] leading-[1.4] transition-colors duration-200",
              done && "text-muted line-through",
            )}
          >
            {task.title || <span className="text-muted">Untitled</span>}
          </span>
        )}
      </div>

      {/* meta */}
      {!isDraft && (
        <div className="flex shrink-0 items-center gap-1.5 pr-1">
          {progress.total > 0 ? (
            <span
              className="tnum inline-flex h-[18px] items-center rounded bg-muted-bg px-1.5 text-[11px] font-medium text-ink-2"
              title={`${progress.done} of ${progress.total} subtasks done`}
            >
              {progress.done}/{progress.total}
            </span>
          ) : null}
          <DateChip date={task.dueDate} status={task.status} />
          <PriorityFlag priority={task.priority} className="ml-0.5" />
        </div>
      )}

      {/* hover actions */}
      {!isDraft && !overlay && (
        <div
          className={cn(
            "flex shrink-0 items-center gap-0.5 transition-opacity duration-150",
            "opacity-0 group-hover/row:opacity-100",
            isDraggingHandle && "opacity-100",
          )}
        >
          {mayHaveSubtasks ? (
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
          ) : null}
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
              <DropdownItem disabled={!mayHaveSubtasks} onSelect={() => actions.addChild(task.id)}>
                Add subtask
              </DropdownItem>
              <DropdownItem disabled={!canIndent} onSelect={() => actions.indent(task.id)}>
                Indent
              </DropdownItem>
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
    return (
      <div className="w-[760px] scale-[1.015] rounded-md border border-accent/35 bg-bg py-0.5 shadow-dialog">
        {body}
      </div>
    );
  }

  return (
    <div
      ref={(el) => {
        measureRef?.(el);
        setDropRef?.(el);
        registerRowRef?.(task.id, el);
      }}
      data-row-id={task.id}
      data-task-select={task.id}
      data-flip={ghost ? undefined : task.id}
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        // A draft row is its own editor; clicking its padding must not cancel it.
        if (!isDraft) actions.select(task.id);
      }}
      onKeyDown={(e) => onRowKeyDown(row, e)}
      className={cn("outline-none", focused && "rounded-md ring-1 ring-inset ring-accent/50")}
    >
      {body}
    </div>
  );
};
