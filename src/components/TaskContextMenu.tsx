import { Trash2 } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TreeRow } from "../lib/types";
import { cn } from "../lib/utils";
import type { RowActions } from "../views/TaskRow";

export interface ContextMenuTarget {
  x: number;
  y: number;
  row: TreeRow;
  canIndent: boolean;
}

/**
 * Right-click menu for a task row: the same actions as the row's 3-dot menu,
 * positioned at the pointer. The WebView's own page menu is suppressed; this is
 * a desktop app, not a browser tab.
 */
export function TaskContextMenu({
  target,
  actions,
  onClose,
}: {
  target: ContextMenuTarget;
  actions: RowActions;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: target.x, y: target.y });
  const id = target.row.task.id;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      x: Math.max(8, Math.min(target.x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(target.y, window.innerHeight - r.height - 8)),
    });
  }, [target.x, target.y]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onViewportChange = () => onClose();
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [onClose]);

  useEffect(() => {
    ref.current
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      ?.focus({ preventScroll: true });
  }, []);

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [
      ...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []),
    ];
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  };

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label="Task actions"
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 min-w-[190px] rounded-lg border border-line bg-bg p-1 text-[13px] text-ink shadow-pop animate-pop-in"
      style={{ left: pos.x, top: pos.y }}
    >
      <MenuItem onSelect={() => run(() => actions.addBelow(id))}>Add task below</MenuItem>
      <MenuItem disabled={target.row.task.parentId !== null} onSelect={() => run(() => actions.addChild(id))}>
        Add subtask
      </MenuItem>
      <MenuItem disabled={!target.canIndent} onSelect={() => run(() => actions.indent(id))}>
        Indent
      </MenuItem>
      <MenuItem disabled={target.row.depth === 0} onSelect={() => run(() => actions.outdent(id))}>
        Outdent
      </MenuItem>
      <Separator />
      <MenuItem onSelect={() => run(() => actions.duplicate(id))}>Duplicate</MenuItem>
      <Separator />
      <MenuItem danger onSelect={() => run(() => actions.remove(id))}>
        <Trash2 className="size-3.5" /> Delete
      </MenuItem>
    </div>,
    document.body,
  );
}

function MenuItem({
  children,
  disabled,
  danger,
  onSelect,
}: {
  children: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex w-full cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none",
        "hover:bg-hover focus:bg-hover [&_svg]:size-4 [&_svg]:text-muted",
        danger && "text-danger hover:bg-danger-soft focus:bg-danger-soft",
        "disabled:pointer-events-none disabled:opacity-40",
      )}
    >
      {children}
    </button>
  );
}

function Separator() {
  return <hr className="my-1 border-0 border-t border-line" />;
}
