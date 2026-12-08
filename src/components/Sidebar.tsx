import {
  CalendarClock,
  CalendarOff,
  CheckCircle2,
  ChevronLeft,
  Inbox,
  Loader,
  Settings,
  Sparkles,
  Sun,
} from "lucide-react";
import { useMemo } from "react";
import { useTodayIso } from "../hooks/useToday";
import { fromISO, today as todayFn } from "../lib/dates";
import { FILTER_LABEL, type FilterId } from "../lib/types";
import { cn } from "../lib/utils";
import { filterCounts } from "../store/selectors";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { updateNeedsAttention, useUpdate } from "../store/update";
import { AnimatedCount } from "./AnimatedCount";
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
  const todayIso = useTodayIso();
  return useMemo(
    () => filterCounts(byId, showCompleted, fromISO(todayIso) ?? todayFn()),
    [byId, showCompleted, todayIso],
  );
}

export function Sidebar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const setPrefs = useUi((s) => s.setPrefs);
  const filter = useUi((s) => s.filter);
  const hotkey = useUi((s) => s.hotkey);
  const updatePending = useUpdate((s) => updateNeedsAttention(s.view));
  const counts = useFilterCounts();

  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col overflow-hidden border-r border-line bg-sidebar transition-[width] duration-220 ease-[cubic-bezier(0.22,1,0.36,1)]",
        collapsed ? "w-12" : "w-60",
      )}
    >
      <div
        className={cn(
          "flex h-12 shrink-0 items-center gap-2",
          collapsed ? "justify-center px-2" : "pl-3 pr-1",
        )}
      >
        {!collapsed ? (
          <img
            src="/app-icon.png"
            alt=""
            className="pointer-events-none -ml-0.5 size-5 shrink-0 animate-fade-in"
            draggable={false}
          />
        ) : null}
        <div className={cn(!collapsed && "ml-auto")}>
          <Tooltip
            content={collapsed ? "Show sidebar · Ctrl+B" : "Collapse sidebar · Ctrl+B"}
            side={collapsed ? "right" : "bottom"}
          >
            <button
              type="button"
              onClick={() => setPrefs({ sidebarCollapsed: !collapsed })}
              className="focus-ring flex size-7 cursor-pointer items-center justify-center rounded-md text-muted transition-[color,background-color,transform] duration-150 hover:bg-hover hover:text-ink active:scale-95"
              aria-label={collapsed ? "Show sidebar" : "Collapse sidebar"}
            >
              <ChevronLeft
                className={cn(
                  "size-4 transition-transform duration-220 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  collapsed && "rotate-180",
                )}
              />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="px-2 pt-1">
        <Tooltip content={collapsed ? `Quick capture · ${hotkey}` : null} side="right">
          <button
            type="button"
            onClick={() => useUi.setState({ captureOpen: true })}
            aria-label="Quick capture"
            className={cn(
              "focus-ring flex h-8 w-full cursor-pointer items-center rounded-md bg-ink text-[13px] font-medium text-bg transition-[background-color,transform,padding] duration-150 hover:bg-ink-2 active:scale-[0.98]",
              collapsed ? "justify-center px-0" : "gap-2 px-2.5",
            )}
          >
            <Sparkles className="size-3.5 shrink-0" />
            {!collapsed ? (
              <>
                <span className="truncate whitespace-nowrap">Quick capture</span>
                <kbd className="ml-auto shrink-0 rounded border border-current/20 px-1 font-mono text-[10px] opacity-70">
                  {hotkey}
                </kbd>
              </>
            ) : null}
          </button>
        </Tooltip>
      </div>

      <nav className="mt-3 flex-1 overflow-y-auto px-2">
        {!collapsed ? (
          <div className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted">Views</div>
        ) : null}
        <div className="space-y-0.5">
          {FILTERS.map(({ id, icon: Icon }) => {
            const active = filter === id;
            const btn = (
              <button
                key={id}
                type="button"
                onClick={() => setPrefs({ filter: id })}
                aria-label={FILTER_LABEL[id]}
                className={cn(
                  "focus-ring group relative flex h-8 w-full cursor-pointer items-center rounded-md text-[13px] transition-[color,background-color,transform] duration-150 active:scale-[0.985]",
                  collapsed ? "justify-center px-0" : "gap-2.5 px-2",
                  active ? "bg-active font-medium text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
                )}
              >
                {active ? (
                  <span
                    aria-hidden
                    className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-accent animate-fade-in"
                  />
                ) : null}
                <Icon
                  className={cn(
                    "size-4 shrink-0 transition-colors duration-150",
                    active ? "text-ink" : "text-muted group-hover:text-ink-2",
                  )}
                  strokeWidth={1.75}
                />
                {!collapsed ? (
                  <>
                    <span className="truncate whitespace-nowrap">{FILTER_LABEL[id]}</span>
                    {counts[id] ? (
                      <AnimatedCount value={counts[id]} className="ml-auto text-[11px] text-muted tnum" />
                    ) : null}
                  </>
                ) : null}
              </button>
            );
            return collapsed ? (
              <Tooltip
                key={id}
                content={counts[id] ? `${FILTER_LABEL[id]} (${counts[id]})` : FILTER_LABEL[id]}
                side="right"
              >
                {btn}
              </Tooltip>
            ) : (
              btn
            );
          })}
        </div>
      </nav>

      <div className="flex items-center gap-1 border-t border-line p-2">
        <Tooltip content={collapsed ? "Settings · Ctrl+," : null} side="right">
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Settings"
            className={cn(
              "focus-ring relative flex h-8 flex-1 cursor-pointer items-center rounded-md text-[13px] text-ink-2 transition-[color,background-color,transform] duration-150 hover:bg-hover hover:text-ink active:scale-[0.985]",
              collapsed ? "justify-center px-0" : "gap-2 px-2",
            )}
          >
            <Settings className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
            {!collapsed ? <span className="truncate whitespace-nowrap">Settings</span> : null}
            {updatePending ? (
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full bg-accent",
                  collapsed ? "absolute right-1.5 top-1.5" : "ml-auto",
                )}
                title="Update available"
              />
            ) : null}
          </button>
        </Tooltip>
      </div>
    </aside>
  );
}
