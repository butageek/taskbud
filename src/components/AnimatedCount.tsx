import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/utils";

/**
 * A count that gives a small pop when its value changes. Tracking the change
 * (rather than animating on mount) matters in virtual rows: a Completed header
 * that merely scrolls back into view should not pulse its badge again.
 */
export function AnimatedCount({ value, className }: { value: number; className?: string }) {
  const [bump, setBump] = useState(0);
  const previous = useRef(value);
  useEffect(() => {
    if (previous.current === value) return;
    previous.current = value;
    setBump((n) => n + 1);
  }, [value]);
  return (
    <span key={bump} className={cn("inline-block", bump > 0 && "animate-count-in", className)}>
      {value}
    </span>
  );
}
