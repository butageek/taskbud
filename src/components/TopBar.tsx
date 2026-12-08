import { CalendarRange, KanbanSquare, LayoutList, Search, Settings, SlidersHorizontal } from "lucide-react";
import { useMemo } from "react";
import { VIEW_LABEL, type ViewId } from "../lib/types";
import { useUi } from "../store/ui";
import { SegmentedControl, type SegmentOption } from "./SegmentedControl";
import {
  DropdownCheckboxItem,
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownSeparator,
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

  const viewOptions = useMemo<SegmentOption<ViewId>[]>(
    () =>
      VIEWS.map(({ id, icon: Icon, shortcut }) => ({
        id,
        label: (
          <>
            <Icon className="size-3.5" strokeWidth={1.75} />
            <span className="hidden sm:inline">{VIEW_LABEL[id]}</span>
          </>
        ),
        wrap: (btn) => (
          <Tooltip content={`${VIEW_LABEL[id]} view · ${shortcut}`} side="bottom">
            {btn}
          </Tooltip>
        ),
      })),
    [],
  );

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-bg px-3">
      <SegmentedControl
        value={view}
        options={viewOptions}
        onChange={(id) => setPrefs({ view: id })}
        asTabs
        ariaLabel="View"
        buttonClassName="h-7 px-2.5 text-[12.5px]"
      />

      <div className="flex-1" />

      <button
        type="button"
        onClick={() => setPalette(true)}
        className="focus-ring flex h-8 w-64 cursor-pointer items-center gap-2 rounded-md border border-line bg-bg px-2.5 text-[12.5px] text-muted transition-[border-color,color,transform] duration-150 hover:border-line-strong hover:text-ink-2 active:scale-[0.99]"
      >
        <Search className="size-3.5" />
        <span className="flex-1 truncate text-center whitespace-nowrap">Search or run a command</span>
        <Kbd>Ctrl</Kbd>
        <Kbd>K</Kbd>
      </button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="focus-ring flex size-8 cursor-pointer items-center justify-center rounded-md text-ink-2 transition-[color,background-color,transform] duration-150 hover:bg-hover hover:text-ink active:scale-95"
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
            Show completed tasks
          </DropdownCheckboxItem>
          {view === "board" ? (
            <DropdownCheckboxItem
              checked={showSubtasksOnBoard}
              onCheckedChange={(v) => setPrefs({ showSubtasksOnBoard: v === true })}
            >
              Show subtasks as cards
            </DropdownCheckboxItem>
          ) : null}
          <DropdownSeparator />
          <DropdownItem onSelect={onOpenSettings}>
            <Settings className="size-3.5" />
            Settings…
          </DropdownItem>
        </DropdownContent>
      </DropdownMenu>

      <button
        type="button"
        onClick={() => setCapture(true)}
        className="focus-ring hidden h-8 cursor-pointer items-center rounded-md bg-ink px-3 text-xs font-medium text-bg transition-[background-color,transform] duration-150 hover:bg-ink-2 active:scale-[0.97] md:flex"
      >
        Add task
      </button>
    </header>
  );
}
