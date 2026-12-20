import { useEffect, useLayoutEffect, useRef } from "react";
import { cn } from "../lib/utils";

export type CommitReason = "enter" | "blur" | "escape";

/**
 * Auto-growing, auto-focused editor for task titles.
 * - Enter commits (then `onEnter` lets the parent open the next row)
 * - Shift+Enter inserts a newline
 * - Escape cancels back to `defaultValue`
 * - Tab / Backspace-on-empty are delegated to `onSpecialKey`
 */
export function InlineTitle({
  defaultValue,
  onCommit,
  onChange,
  onEnter,
  onSpecialKey,
  className,
  placeholder,
  selectAll,
  autoFocus = true,
}: {
  defaultValue: string;
  onCommit: (value: string, reason: CommitReason) => void;
  /** Reports edits before commit, so a closing parent can flush pending text. */
  onChange?: (value: string) => void;
  onEnter?: (value: string) => void;
  onSpecialKey?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean | undefined;
  className?: string;
  placeholder?: string;
  selectAll?: boolean;
  autoFocus?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const committed = useRef(false);

  useLayoutEffect(() => {
    if (!autoFocus) return;
    const el = ref.current;
    if (!el) return;
    el.focus();
    if (selectAll) el.select();
    else {
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
    // Keep the caret visible in the one-line draft editor.
    el.scrollLeft = el.scrollWidth;
  }, [autoFocus, selectAll]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onblur = () => {
      if (!committed.current) {
        committed.current = true;
        onCommit(el.value, "blur");
      }
    };
    el.addEventListener("blur", onblur);
    return () => el.removeEventListener("blur", onblur);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCommit]);

  return (
    <textarea
      ref={ref}
      rows={1}
      defaultValue={defaultValue}
      placeholder={placeholder}
      spellCheck={false}
      className={cn(
        "autogrow block w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-muted",
        className,
      )}
      onFocus={() => {
        // Re-arm for persistent editors (like DetailPanel) that stay mounted across edits.
        committed.current = false;
      }}
      onChange={(e) => {
        // A new edit re-arms the editor: Enter commits without blurring a
        // persistent editor (DetailPanel), so without this the next Enter,
        // Escape or blur would be swallowed as already-committed.
        committed.current = false;
        onChange?.(e.target.value);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          if (committed.current) return;
          committed.current = true;
          const v = ref.current?.value ?? "";
          onCommit(v, "enter");
          onEnter?.(v);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          if (committed.current) return;
          committed.current = true;
          if (ref.current) ref.current.value = defaultValue;
          onCommit(defaultValue, "escape");
          ref.current?.blur();
          return;
        }
        if (onSpecialKey?.(e)) {
          e.preventDefault();
        }
      }}
    />
  );
}
