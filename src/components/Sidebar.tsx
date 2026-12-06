import { differenceInCalendarDays } from "date-fns";
import {
  CalendarClock,
  CalendarOff,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Inbox,
  Loader,
  Settings,
  Sparkles,
  Sun,
} from "lucide-react";
import { useMemo } from "react";
import { fromISO, today as todayFn } from "../lib/dates";
import { FILTER_LABEL, type FilterId } from "../lib/types";
import { cn } from "../lib/utils";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { Tooltip } from "./ui/tooltip";

const FILTERS: { id: FilterId; icon: typeof Inbox }[] = [
  { id: "all", icon: Inbox },
  { id: "today", icon: Sun },
  { id: "upcoming", icon: CalendarClock },
  { id: "inProgress", icon: Loader },
  { id: "completed", icon: CheckCircle2 },
  { id: "noDate", icon: CalendarOff },
];

export function useFilterCounts(): Record<FilterId, number> {
  const byId = useTasks((s) => s.byId);
  const showCompleted = useUi((s) => s.showCompleted);
  return useMemo(() => {
    const today = todayFn();
    const counts: Record<FilterId, number> = {
      all: 0,
      today: 0,
      upcoming: 0,
      inProgress: 0,
      completed: 0,
      noDate: 0,
    };
    for (const t of Object.values(byId)) {
      if (t.status === "done") {
        counts.completed += 1;
        if (showCompleted) counts.all += 1;
        continue;
      }
      counts.all += 1;
      const d = fromISO(t.dueDate);
      if (!d) counts.noDate += 1;
      else {
        const diff = differenceInCalendarDays(d, today);
        if (diff <= 0) counts.today += 1;
        else if (diff < 7) counts.upcoming += 1;
      }
      if (t.status === "inProgress") counts.inProgress += 1;
    }
    return counts;
  }, [byId, showCompleted]);
}

export function Sidebar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const setPrefs = useUi((s) => s.setPrefs);
  const filter = useUi((s) => s.filter);
  const hotkey = useUi((s) => s.hotkey);
  const counts = useFilterCounts();

  if (collapsed) {
    return (
      <aside className="flex w-12 shrink-0 flex-col items-center border-r border-line bg-sidebar py-2">
        <button
          type="button"
          onClick={() => setPrefs({ sidebarCollapsed: false })}
          className="focus-ring flex size-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink"
          aria-label="Show sidebar"
        >
          <ChevronRight className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => useUi.setState({ captureOpen: true })}
          className="focus-ring mt-2 flex size-8 items-center justify-center rounded-md bg-ink text-bg hover:bg-ink-2"
          aria-label="Quick capture"
        >
          <Sparkles className="size-4" />
        </button>
      </aside>
    );
  }

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-sidebar">
      <div className="flex h-12 items-center gap-2 pl-3 pr-1">
        <img src="/app-icon.png" alt="" className="size-5 -ml-0.5 pointer-events-none" draggable={false} />
        <div className="ml-auto">
          <Tooltip content="Collapse sidebar" side="bottom">
            <button
              type="button"
              onClick={() => setPrefs({ sidebarCollapsed: true })}
              className="focus-ring flex size-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink"
              aria-label="Collapse sidebar"
            >
              <ChevronLeft className="size-4" />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="px-2 pt-1">
        <button
          type="button"
          onClick={() => useUi.setState({ captureOpen: true })}
          className="focus-ring flex h-8 w-full items-center gap-2 rounded-md bg-ink px-2.5 text-[13px] font-medium text-bg transition-colors hover:bg-ink-2"
        >
          <Sparkles className="size-3.5" />
          Quick capture
          <kbd className="ml-auto rounded border border-current/20 px-1 font-mono text-[10px] opacity-70">
            {hotkey}
          </kbd>
        </button>
      </div>

      <nav className="mt-3 flex-1 overflow-y-auto px-2">
        <div className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted">Views</div>
        {FILTERS.map(({ id, icon: Icon }) => {
          const active = filter === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setPrefs({ filter: id })}
              className={cn(
                "focus-ring group flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors",
                active ? "bg-active font-medium text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
              )}
            >
              <Icon className={cn("size-4", active ? "text-ink" : "text-muted")} strokeWidth={1.75} />
              <span className="truncate">{FILTER_LABEL[id]}</span>
              {counts[id] ? <span className="ml-auto text-[11px] text-muted tnum">{counts[id]}</span> : null}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-1 border-t border-line p-2">
        <button
          type="button"
          onClick={onOpenSettings}
          className="focus-ring flex h-8 flex-1 items-center gap-2 rounded-md px-2 text-[13px] text-ink-2 hover:bg-hover hover:text-ink"
        >
          <Settings className="size-4 text-muted" strokeWidth={1.75} />
          Settings
        </button>
        <button
          type="button"
          onClick={() => useUi.setState({ breakdown: { parentId: null, text: "" } })}
          className="focus-ring flex size-8 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink"
          aria-label="Break down a task with AI"
          title="Break down with AI"
        >
          <Sparkles className="size-4" strokeWidth={1.75} />
        </button>
      </div>
    </aside>
  );
}
