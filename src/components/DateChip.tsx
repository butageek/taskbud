import { CalendarDays } from "lucide-react";
import { dueState, formatDue } from "../lib/dates";
import { cn } from "../lib/utils";

const STATE_CLASS = {
  none: "",
  overdue: "bg-danger-soft text-danger",
  soon: "bg-warning-soft text-[color:var(--warning)]",
  normal: "text-ink-2",
  done: "text-muted line-through",
} as const;

export function DateChip({
  date,
  status,
  className,
  icon,
}: {
  date: string | null;
  status: string;
  className?: string;
  icon?: boolean;
}) {
  const label = formatDue(date);
  if (!label) return null;
  const state = dueState(date, status);
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[11.5px] font-medium transition-colors duration-200 tnum",
        STATE_CLASS[state],
        className,
      )}
    >
      {icon ? <CalendarDays className="size-3" /> : null}
      {label}
    </span>
  );
}

export function DateDot({ date, status }: { date: string | null; status: string }) {
  const state = dueState(date, status);
  if (state === "none") return null;
  const color = state === "overdue" ? "var(--danger)" : state === "soon" ? "var(--warning)" : "var(--muted)";
  return <span className="inline-block size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />;
}
