import * as RadixDialog from "@radix-ui/react-dialog";
import {
  CalendarRange,
  CheckCircle2,
  CornerDownLeft,
  Inbox,
  KanbanSquare,
  LayoutList,
  Plus,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import type { Task, ViewId } from "../lib/types";
import { cn, count } from "../lib/utils";
import { revealTask } from "../store/navigation";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { DateChip } from "./DateChip";
import { StatusIcon } from "./StatusIcon";
import { toast } from "./Toaster";
import { Dialog, DialogContent } from "./ui/dialog";
import { Kbd } from "./ui/kbd";

interface Command {
  id: string;
  label: string;
  icon: ReactNode;
  hint?: string;
  run: () => void;
}

const VIEW_ICON: Record<ViewId, ReactNode> = {
  list: <LayoutList className="size-4" />,
  board: <KanbanSquare className="size-4" />,
  timeline: <CalendarRange className="size-4" />,
};

export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen);
  const hotkey = useUi((s) => s.hotkey);
  const showCompleted = useUi((s) => s.showCompleted);
  const setPrefs = useUi((s) => s.setPrefs);
  const setOpen = (v: boolean) => useUi.setState({ paletteOpen: v });
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Task[]>([]);
  const [active, setActive] = useState(0);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const commands = useMemo<Command[]>(() => {
    return [
      {
        id: "capture",
        label: "Quick capture",
        icon: <Inbox className="size-4" />,
        hint: hotkey,
        run: () => useUi.setState({ captureOpen: true }),
      },
      {
        id: "new",
        label: "New top-level task",
        icon: <Plus className="size-4" />,
        run: () => useUi.setState({ captureOpen: true }),
      },
      {
        id: "breakdown",
        label: "Break down a task with AI",
        icon: <Sparkles className="size-4" />,
        run: () => useUi.setState({ breakdown: { parentId: null, text: "" } }),
      },
      {
        id: "view-list",
        label: "Switch to List view",
        icon: VIEW_ICON.list,
        hint: "Ctrl+1",
        run: () => setPrefs({ view: "list" }),
      },
      {
        id: "view-board",
        label: "Switch to Board view",
        icon: VIEW_ICON.board,
        hint: "Ctrl+2",
        run: () => setPrefs({ view: "board" }),
      },
      {
        id: "view-timeline",
        label: "Switch to Timeline view",
        icon: VIEW_ICON.timeline,
        hint: "Ctrl+3",
        run: () => setPrefs({ view: "timeline" }),
      },
      {
        id: "toggle-completed",
        label: `${showCompleted ? "Hide" : "Show"} completed tasks`,
        icon: <CheckCircle2 className="size-4" />,
        run: () => setPrefs({ showCompleted: !useUi.getState().showCompleted }),
      },
      {
        id: "settings",
        label: "Open settings",
        icon: <Settings className="size-4" />,
        hint: "Ctrl+,",
        run: () => useUi.setState({ settingsOpen: true }),
      },
    ];
  }, [hotkey, showCompleted, setPrefs]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setResults([]);
    setActive(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const handle = window.setTimeout(() => {
      api
        .searchTasks(q, 8)
        .then((r) => {
          if (cancelled) return;
          setResults(r);
          setActive(0);
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [query]);

  const filteredCommands = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(q));
  }, [commands, query]);

  const createItem = query.trim() ? { id: "__create__", title: query.trim() } : null;

  const items: { kind: "task" | "command" | "create"; key: string; task?: Task; command?: Command }[] = [
    ...(createItem ? [{ kind: "create" as const, key: "__create__" }] : []),
    ...results.map((t) => ({ kind: "task" as const, key: t.id, task: t })),
    ...filteredCommands.map((c) => ({ kind: "command" as const, key: c.id, command: c })),
  ];

  const runItem = (item: (typeof items)[number] | undefined) => {
    if (!item) return;
    if (item.kind === "task" && item.task) {
      revealTask(item.task.id, { view: "list" });
    } else if (item.kind === "command" && item.command) {
      item.command.run();
    } else if (item.kind === "create") {
      const title = query.trim();
      void useTasks
        .getState()
        .create({ title })
        .then((t) => {
          toast("Task added", {
            description: title,
            action: { label: "View", onClick: () => revealTask(t.id, { view: "list" }) },
          });
        })
        .catch((e) => toast.error("Couldn't add task", { description: String(e) }));
    }
    setOpen(false);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll whenever the active index changes
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className="top-[16vh] max-w-xl translate-y-0 overflow-hidden p-0"
      >
        <RadixDialog.Title className="sr-only">Search and commands</RadixDialog.Title>
        <div className="flex h-12 items-center gap-2.5 border-b border-line px-3.5">
          <Search className="size-4 text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tasks or type a command…"
            className="h-full flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(items.length - 1, a + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(0, a - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                runItem(items[active]);
              }
            }}
          />
          <Kbd>Esc</Kbd>
        </div>
        <div ref={listRef} className="max-h-[min(52vh,420px)] overflow-y-auto py-1.5">
          {items.length === 0 && !searching ? (
            <div className="px-4 py-8 text-center text-[13px] text-muted">No matches</div>
          ) : null}
          {items.map((item, i) => {
            const task = item.task;
            const isActive = i === active;
            return (
              <button
                key={item.key}
                type="button"
                data-active={isActive}
                onMouseMove={() => setActive(i)}
                onClick={() => runItem(item)}
                className={cn(
                  "flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px]",
                  isActive ? "bg-hover" : "",
                )}
              >
                {item.kind === "task" && task ? (
                  <>
                    <StatusIcon status={task.status} size="sm" />
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate",
                        task.status === "done" && "text-muted line-through",
                      )}
                    >
                      {task.title}
                    </span>
                    <DateChip date={task.dueDate} status={task.status} />
                    <span className="text-[11px] text-muted">Open</span>
                  </>
                ) : null}
                {item.kind === "command" && item.command ? (
                  <>
                    <span className="text-muted">{item.command.icon}</span>
                    <span className="flex-1">{item.command.label}</span>
                    {item.command.hint ? <Kbd>{item.command.hint}</Kbd> : null}
                  </>
                ) : null}
                {item.kind === "create" ? (
                  <>
                    <span className="text-accent">
                      <Plus className="size-4" />
                    </span>
                    <span className="flex-1">
                      Add task <span className="font-medium text-ink">“{query.trim()}”</span>
                    </span>
                    <Kbd>
                      <CornerDownLeft className="size-3" />
                    </Kbd>
                  </>
                ) : null}
              </button>
            );
          })}
          {searching ? <div className="px-4 py-2 text-[11px] text-muted">Searching…</div> : null}
        </div>
        <div className="flex items-center gap-3 border-t border-line px-3.5 py-2 text-[11px] text-muted">
          <span className="flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> navigate
          </span>
          <span className="flex items-center gap-1">
            <Kbd>Enter</Kbd> open
          </span>
          <span className="ml-auto">{count(results.length, "task")} found</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
