import { Fragment, type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../lib/utils";

export interface SegmentOption<T extends string> {
  id: T;
  label: ReactNode;
  ariaLabel?: string;
  title?: string;
  /** Wrap each button (e.g. with a Tooltip) without breaking measurement. */
  wrap?: (button: ReactNode) => ReactNode;
}

/**
 * Segmented control with a smooth sliding active pill. Measures the active
 * button's box inside the track so the pill glides cleanly between options
 * without layout shift or third-party animation dependencies.
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  className,
  buttonClassName,
  asTabs = false,
  ariaLabel,
}: {
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  buttonClassName?: string;
  asTabs?: boolean;
  ariaLabel?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef(new Map<string, HTMLButtonElement>());
  const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const measure = useCallback(
    (animate: boolean) => {
      const track = trackRef.current;
      const btn = btnRefs.current.get(value);
      if (!track || !btn) return;
      const tr = track.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      setPill({ left: br.left - tr.left, width: br.width, ready: animate });
    },
    [value],
  );

  const mounted = useRef(false);
  useLayoutEffect(() => {
    measure(mounted.current);
    mounted.current = true;
  }, [measure]);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure(false));
    ro.observe(track);
    return () => ro.disconnect();
  }, [measure]);

  const setBtnRef = (id: string) => (el: HTMLButtonElement | null) => {
    if (el) btnRefs.current.set(id, el);
    else btnRefs.current.delete(id);
  };

  const content = (
    <>
      {pill.width > 0 ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-y-0.5 left-0 rounded-md bg-raised shadow-sm",
            pill.ready && "transition-[transform,width] duration-220 ease-[cubic-bezier(0.22,1,0.36,1)]",
          )}
          style={{ width: pill.width, transform: `translateX(${pill.left}px)` }}
        />
      ) : null}
      {options.map((opt) => {
        const active = value === opt.id;
        const btnClass = cn(
          "focus-ring relative z-10 flex cursor-pointer items-center justify-center gap-1.5 rounded-md font-medium transition-colors duration-150",
          active ? "text-ink" : "text-ink-2 hover:text-ink",
          buttonClassName,
        );
        const btn = asTabs ? (
          <button
            key={opt.id}
            ref={setBtnRef(opt.id)}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={opt.ariaLabel}
            title={opt.title}
            onClick={() => onChange(opt.id)}
            className={btnClass}
          >
            {opt.label}
          </button>
        ) : (
          <button
            key={opt.id}
            ref={setBtnRef(opt.id)}
            type="button"
            aria-pressed={active}
            aria-label={opt.ariaLabel}
            title={opt.title}
            onClick={() => onChange(opt.id)}
            className={btnClass}
          >
            {opt.label}
          </button>
        );
        return opt.wrap ? <Fragment key={opt.id}>{opt.wrap(btn)}</Fragment> : btn;
      })}
    </>
  );

  const trackClass = cn("relative inline-flex items-center rounded-lg bg-muted-bg p-0.5", className);
  return asTabs ? (
    <div ref={trackRef} role="tablist" aria-label={ariaLabel} className={trackClass}>
      {content}
    </div>
  ) : (
    <div ref={trackRef} role="group" aria-label={ariaLabel} className={trackClass}>
      {content}
    </div>
  );
}
