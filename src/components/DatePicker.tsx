import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { fromISO, toISO } from "../lib/dates";
import { cn } from "../lib/utils";
import { IconButton } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const QUICK = [
  { label: "Today", offset: 0 },
  { label: "Tomorrow", offset: 1 },
  { label: "Next week", offset: 7 },
  { label: "Next month", offset: 30 },
] as const;

export function DatePicker({
  value,
  onChange,
  children,
  align = "start",
}: {
  value: string | null;
  onChange: (iso: string | null) => void;
  children: ReactNode;
  align?: "start" | "end" | "center";
}) {
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(() => startOfMonth(fromISO(value) ?? new Date()));

  const days = useMemo(() => {
    const first = startOfWeek(startOfMonth(cursor), { weekStartsOn: 1 });
    const last = endOfWeek(endOfMonth(cursor), { weekStartsOn: 1 });
    return eachDayOfInterval({ start: first, end: last });
  }, [cursor]);

  const pick = (iso: string | null) => {
    onChange(iso);
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setCursor(startOfMonth(fromISO(value) ?? new Date()));
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align={align} className="w-auto p-2">
        <div className="flex">
          <div className="flex flex-col gap-0.5 pr-2 border-r border-line">
            {QUICK.map((q) => (
              <button
                key={q.label}
                type="button"
                className="rounded-md px-2 py-1 text-left text-xs text-ink-2 hover:bg-hover hover:text-ink"
                onClick={() => pick(toISO(addDaysLocal(q.offset)))}
              >
                {q.label}
              </button>
            ))}
            {value ? (
              <button
                type="button"
                className="mt-1 flex items-center gap-1 rounded-md px-2 py-1 text-left text-xs text-danger hover:bg-danger-soft"
                onClick={() => pick(null)}
              >
                <X className="size-3" /> Clear
              </button>
            ) : null}
          </div>
          <div className="w-[232px] pl-2">
            <div className="mb-1 flex items-center justify-between px-1">
              <div className="text-xs font-semibold text-ink">{format(cursor, "MMMM yyyy")}</div>
              <div className="flex gap-0.5">
                <IconButton label="Previous month" onClick={() => setCursor(addMonths(cursor, -1))}>
                  <ChevronLeft />
                </IconButton>
                <IconButton label="Today" onClick={() => setCursor(startOfMonth(new Date()))}>
                  <span className="size-1.5 rounded-full bg-accent" />
                </IconButton>
                <IconButton label="Next month" onClick={() => setCursor(addMonths(cursor, 1))}>
                  <ChevronRight />
                </IconButton>
              </div>
            </div>
            <div className="grid grid-cols-7 text-center text-[10px] font-medium uppercase text-muted">
              {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => (
                <div key={d} className="py-1">
                  {d}
                </div>
              ))}
            </div>
            <div key={format(cursor, "yyyy-MM")} className="grid grid-cols-7 gap-0.5 animate-fade-in">
              {days.map((d) => {
                const iso = toISO(d);
                const selected = value === iso;
                const today = isSameDay(d, new Date());
                return (
                  <button
                    key={iso}
                    type="button"
                    onClick={() => pick(iso)}
                    className={cn(
                      "flex h-7 cursor-pointer items-center justify-center rounded-md text-xs transition-[background-color,color,transform] duration-150 active:scale-90 tnum",
                      !isSameMonth(d, cursor) && "text-faint",
                      selected ? "bg-accent font-semibold text-white shadow-sm" : "hover:bg-hover",
                      today && !selected && "font-semibold text-accent-ink",
                    )}
                  >
                    {format(d, "d")}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function addDaysLocal(n: number): Date {
  const d = startOfDay(new Date());
  d.setDate(d.getDate() + n);
  return d;
}
