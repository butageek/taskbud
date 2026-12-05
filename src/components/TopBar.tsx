import {
  CalendarRange,
  Check,
  KanbanSquare,
  LayoutList,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";
import { VIEW_LABEL, type ViewId } from "../lib/types";
import { cn } from "../lib/utils";
import { useUi } from "../store/ui";
import {
  DropdownCheckboxItem,
  DropdownContent,
  DropdownLabel,
  DropdownMenu,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Kbd } from "./ui/kbd";
import { Tooltip } from "./ui/tooltip";

const VIEWS: { id: ViewId; icon: typeof LayoutList; shortcut: string }[] = [
  { id: "list", icon: LayoutList, shortcut: "Ctrl+1" },
  { id: "board", icon: KanbanSquare, shortcut: "Ctrl+2" },
  { id: "timeline", icon: CalendarRange, shortcut: "Ctrl+3" },
];

export function TopBar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const view = useUi((s) => s.view);
  const setPrefs = useUi((s) => s.setPrefs);
  const showCompleted = useUi((s) => s.showCompleted);
  const showSubtasksOnBoard = useUi((s) => s.showSubtasksOnBoard);
  const setPalette = (v: boolean) => useUi.setState({ paletteOpen: v });
  const setCapture = (v: boolean) => useUi.setState({ captureOpen: v });

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-bg px-3">
      <div className="flex items-center rounded-lg bg-muted-bg p-0.5" role="tablist" aria-label="View">
        {VIEWS.map(({ id, icon: Icon, shortcut }) => {
          const active = view === id;
          return (
            <Tooltip key={id} content={`${VIEW_LABEL[id]} view · ${shortcut}`} side="bottom">
              <button
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setPrefs({ view: id })}
                className={cn(
                  "focus-ring flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] font-medium transition-colors",
                  active ? "bg-bg text-ink shadow-sm" : "text-ink-2 hover:text-ink",
                )}
              >
                <Icon className="size-3.5" strokeWidth={1.75} />
                <span className="hidden sm:inline">{VIEW_LABEL[id]}</span>
              </button>
            </Tooltip>
          );
        })}
      </div>

      <div className="flex-1" />

      <button
        type="button"
        onClick={() => setPalette(true)}
        className="focus-ring flex h-8 w-64 items-center gap-2 rounded-md border border-line bg-bg px-2.5 text-[12.5px] text-muted transition-colors hover:border-line-strong hover:text-ink-2"
      >
        <Search className="size-3.5" />
        <span className="flex-1 truncate text-center whitespace-nowrap">Search or run a command</span>
        <Kbd>Ctrl</Kbd>
        <Kbd>K</Kbd>
      </button>

      <Tooltip content="Break down a task with AI" side="bottom">
        <button
          type="button"
          onClick={() => useUi.getState().openBreakdown(null, "")}
          className="focus-ring flex size-8 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink"
          aria-label="Break down with AI"
        >
          <Sparkles className="size-4" strokeWidth={1.75} />
        </button>
      </Tooltip>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="focus-ring flex size-8 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink"
            aria-label="Display options"
          >
            <SlidersHorizontal className="size-4" strokeWidth={1.75} />
          </button>
        </DropdownMenuTrigger>
        <DropdownContent align="end">
          <DropdownLabel>Display</DropdownLabel>
          <DropdownCheckboxItem
            checked={showCompleted}
            onCheckedChange={(v) => setPrefs({ showCompleted: v === true })}
          >
            <Check className="size-3.5 opacity-0" />
            Show completed tasks
          </DropdownCheckboxItem>
          {view === "board" ? (
            <DropdownCheckboxItem
              checked={showSubtasksOnBoard}
              onCheckedChange={(v) => setPrefs({ showSubtasksOnBoard: v === true })}
            >
              <Check className="size-3.5 opacity-0" />
              Show subtasks as cards
            </DropdownCheckboxItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownItem onSelect={onOpenSettings}>
            <Settings className="size-3.5" />
            Settings…
          </DropdownItem>
        </DropdownContent>
      </DropdownMenu>

      <button
        type="button"
        onClick={() => setCapture(true)}
        className="focus-ring hidden h-8 items-center rounded-md bg-ink px-3 text-xs font-medium text-bg hover:bg-ink-2 md:flex"
      >
        Add task
      </button>
    </header>
  );
}

function DropdownMenuSeparator() {
  return <div className="my-1 h-px bg-line" />;
}

function DropdownItem({ children, onSelect }: { children: ReactNode; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-ink outline-none hover:bg-hover [&_svg]:size-3.5 [&_svg]:text-muted"
    >
      {children}
    </button>
  );
}
