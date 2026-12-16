import { Sparkles, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatDue } from "../lib/dates";
import { type ParsedQuick, parseQuickText } from "../lib/nl";
import { PRIORITY_LABEL } from "../lib/types";
import { errorMessage } from "../lib/utils";
import { PriorityFlag } from "./StatusIcon";

export function CaptureForm({
  brand = false,
  onSubmit,
  onClose,
  onError,
}: {
  brand?: boolean;
  onSubmit: (parsed: ParsedQuick) => Promise<void> | void;
  onClose?: () => void;
  onError?: (e: unknown) => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    inputRef.current?.focus();
  }, []);

  const parsed = useMemo(() => parseQuickText(text), [text]);
  const canAdd = parsed.title.trim().length > 0 && !busy;
  const hasMeta = parsed.title.trim().length > 0 && (parsed.dueDate !== null || parsed.priority !== null);

  const submit = async () => {
    if (!canAdd) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(parsed);
      setText("");
    } catch (e) {
      if (onError) onError(e);
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="flex items-center gap-3 px-4 py-3">
        {brand ? (
          <>
            <img src="/app-icon.png" alt="" className="size-5 shrink-0 rounded-[5px]" draggable={false} />
            <span className="shrink-0 text-[12.5px] font-semibold text-ink-2">Taskbud</span>
            <span aria-hidden className="h-4 w-px shrink-0 bg-line" />
          </>
        ) : (
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-ink text-bg">
            <Sparkles className="size-3.5" />
          </span>
        )}
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            } else if (e.key === "Escape" && !e.nativeEvent.isComposing && onClose) {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder="What needs doing?"
          className="h-8 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted"
          spellCheck={false}
        />
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="focus-ring flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-hover hover:text-ink"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        ) : null}
      </div>
      {hasMeta ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-2.5 text-[12px] text-ink-2">
          {parsed.dueDate ? (
            <span
              key={parsed.dueDate}
              className="inline-flex items-center gap-1.5 rounded-md bg-muted-bg px-2 py-1 animate-chip-in"
            >
              <span className="size-1.5 rounded-full" style={{ background: "var(--info)" }} />
              Due {formatDue(parsed.dueDate)}
            </span>
          ) : null}
          {parsed.priority ? (
            <span
              key={parsed.priority}
              className="inline-flex items-center gap-1.5 rounded-md bg-muted-bg px-2 py-1 animate-chip-in"
            >
              <PriorityFlag priority={parsed.priority} />
              {PRIORITY_LABEL[parsed.priority]}
            </span>
          ) : null}
        </div>
      ) : null}
      {error ? <div className="border-t border-line px-4 py-2 text-[12px] text-danger">{error}</div> : null}
    </div>
  );
}
