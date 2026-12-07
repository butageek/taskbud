import { useCallback, useEffect, useRef, useState } from "react";
import { captureAccelerator, hotkeyParts, modifiersOf } from "../../lib/hotkey";
import { cn } from "../../lib/utils";
import { Kbd } from "./kbd";

/**
 * Records a global shortcut from the keyboard.
 *
 * While capturing, keydown/keyup are intercepted on `window` in the capture
 * phase: the dialog's dismiss layer listens on `document` in the capture phase
 * and would close the dialog on Esc, and the app's global shortcuts would
 * otherwise fire for whatever combination is being recorded. Esc leaves
 * capture mode (and only that), Tab leaves and moves focus normally.
 */
export function HotkeyInput({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (accelerator: string) => void;
  className?: string;
}) {
  const [capturing, setCapturing] = useState(false);
  const [held, setHeld] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The parent passes a fresh closure each render; keep the listeners stable
  // for the whole capture instead of re-subscribing them on every keystroke.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const stop = useCallback(() => {
    setCapturing(false);
    setHeld([]);
    setError(null);
  }, []);

  useEffect(() => {
    if (!capturing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        stop();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        stop();
        return;
      }
      const result = captureAccelerator(e);
      setHeld(result.held);
      if (result.kind === "captured") {
        onChangeRef.current(result.accelerator);
        stop();
      } else if (result.kind === "rejected") {
        setError(result.message);
      } else {
        setError(null);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Tab") return;
      e.preventDefault();
      e.stopPropagation();
      setHeld(modifiersOf(e));
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [capturing, stop]);

  const parts = hotkeyParts(value);

  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => {
          setCapturing(true);
          setError(null);
        }}
        onBlur={stop}
        className={cn(
          "focus-ring flex h-8 w-full items-center gap-1 rounded-md border bg-input px-2 text-left text-[13px]",
          capturing ? "border-accent" : "border-line hover:border-line-strong",
        )}
      >
        {capturing ? (
          <>
            {held.map((mod) => (
              <Kbd key={mod}>{mod}</Kbd>
            ))}
            <span className={cn("text-[12px]", held.length ? "text-ink-2" : "text-muted")}>
              {held.length ? "…" : "Press a shortcut"}
            </span>
            <span className="ml-auto text-[10.5px] text-muted">Esc to cancel</span>
          </>
        ) : parts.length ? (
          parts.map((part) => <Kbd key={part}>{part}</Kbd>)
        ) : (
          <span className="text-[12px] text-muted">Not set — click to record</span>
        )}
      </button>
      {error ? (
        <span role="status" className="mt-1 block text-[11px] text-warning">
          {error}
        </span>
      ) : null}
    </div>
  );
}
