import { useEffect, useState } from "react";
import { today, toISO } from "../lib/dates.ts";

/**
 * Returns today's local `YYYY-MM-DD` and ticks once at local midnight (or on
 * window focus/visibility after sleep) so a tray-resident app never gets stuck
 * on yesterday's "Today" / "Upcoming" filters.
 */
export function useTodayIso(): string {
  const [iso, setIso] = useState(() => toISO(today()));

  useEffect(() => {
    let timer: number | undefined;
    const sync = () => {
      const next = toISO(today());
      setIso((cur) => (cur === next ? cur : next));
    };
    const schedule = () => {
      const now = new Date();
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
      const ms = Math.max(1000, nextMidnight.getTime() - now.getTime());
      timer = window.setTimeout(() => {
        sync();
        schedule();
      }, ms);
    };
    schedule();
    const onResume = () => {
      if (document.visibilityState === "visible") sync();
    };
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, []);

  return iso;
}
