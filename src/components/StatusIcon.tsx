import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PRIORITY_LABEL, type Priority, STATUS_LABEL, type Status } from "../lib/types";
import { cn } from "../lib/utils";

const SIZE = { sm: "size-3.5", md: "size-[18px]", lg: "size-5", xl: "size-6" } as const;

export function statusColor(status: Status): string {
  switch (status) {
    case "done":
      return "var(--success)";
    case "inProgress":
      return "var(--warning)";
    default:
      return "var(--muted)";
  }
}

/** Asana-style circular status indicator. */
export function StatusIcon({
  status,
  size = "md",
  className,
}: {
  status: Status;
  size?: keyof typeof SIZE;
  className?: string;
}) {
  return (
    <span
      role="img"
      aria-label={STATUS_LABEL[status]}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border-[1.5px] transition-[background-color,border-color] duration-150",
        SIZE[size],
        className,
      )}
      style={{
        borderColor: statusColor(status),
        backgroundColor:
          status === "done" ? "var(--success)" : status === "inProgress" ? "transparent" : "transparent",
      }}
    >
      {status === "done" && <Check className="size-[70%] text-white" strokeWidth={3.5} />}
      {status === "inProgress" && (
        <span className="absolute inset-y-0 left-0 w-1/2" style={{ backgroundColor: "var(--warning)" }} />
      )}
    </span>
  );
}

/** Clickable checkbox: click toggles done, shift/alt-click cycles status. */
export function TaskCheckbox({
  status,
  onToggle,
  onCycle,
  size = "md",
  className,
  label = "Toggle complete",
}: {
  status: Status;
  onToggle: () => void;
  onCycle: () => void;
  size?: keyof typeof SIZE;
  className?: string;
  label?: string;
}) {
  // Status can change from anywhere (this click, a parent's cascade, the detail
  // pane), so celebrate the transition here rather than on mount: a completed
  // row that merely scrolls into view must not pop again.
  const [pop, setPop] = useState(0);
  const previous = useRef(status);
  useEffect(() => {
    if (previous.current === status) return;
    previous.current = status;
    setPop((n) => n + 1);
  }, [status]);

  return (
    <button
      type="button"
      aria-label={label}
      title={`${STATUS_LABEL[status]} · click to toggle, shift-click to cycle`}
      onClick={(e) => {
        e.stopPropagation();
        if (e.shiftKey || e.altKey) onCycle();
        else onToggle();
      }}
      className={cn(
        "focus-ring group/checkbox relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded",
        className,
      )}
    >
      <StatusIcon
        key={`icon-${pop}`}
        status={status}
        size={size}
        className={cn(
          "transition-transform group-hover/checkbox:scale-110 group-active/checkbox:scale-95",
          pop > 0 && "animate-check-pop",
        )}
      />
      {pop > 0 && status === "done" ? (
        <span
          key={`burst-${pop}`}
          aria-hidden
          className="pointer-events-none absolute inset-0 animate-check-burst rounded-full border border-success opacity-0"
        />
      ) : null}
      {pop > 0 && status === "inProgress" ? (
        <span
          key={`progress-${pop}`}
          aria-hidden
          className="pointer-events-none absolute inset-0 animate-progress-pulse rounded-full border border-warning opacity-0"
        />
      ) : null}
    </button>
  );
}

export function priorityColor(priority: Priority): string | null {
  switch (priority) {
    case 3:
      return "var(--danger)";
    case 2:
      return "var(--warning)";
    case 1:
      return "var(--info)";
    default:
      return null;
  }
}

/** Solid flag for priorities > 0. */
export function PriorityFlag({ priority, className }: { priority: Priority; className?: string }) {
  const color = priorityColor(priority);
  if (!color) return null;
  return (
    <span
      role="img"
      aria-label={PRIORITY_LABEL[priority]}
      title={PRIORITY_LABEL[priority]}
      className={cn("inline-block h-3 w-2 shrink-0", className)}
      style={{
        backgroundColor: color,
        clipPath: "polygon(0 0, 100% 0, 100% 60%, 50% 45%, 0 60%)",
      }}
    />
  );
}
