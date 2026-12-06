import {
  addDays,
  addMonths,
  addWeeks,
  differenceInCalendarDays,
  format,
  isAfter,
  isBefore,
  isSameDay,
  isSameMonth,
  isToday,
  parseISO,
  startOfMonth,
  startOfWeek,
} from "date-fns";

export const ISO = "yyyy-MM-dd";

/** Parse a YYYY-MM-DD string as local midnight (invalid → null). */
export function fromISO(s: string | null | undefined): Date | null {
  if (!s) return null;
  const d = parseISO(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function toISO(d: Date): string {
  return format(d, ISO);
}

export function today(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

export function addUnits(d: Date, n: number, unit: "day" | "week" | "month"): Date {
  if (unit === "day") return addDays(d, n);
  if (unit === "week") return addWeeks(d, n);
  return addMonths(d, n);
}

/** Human-friendly date chip: "Today", "Tomorrow", "Yesterday", "Mon 12", "12 Aug 2026". */
export function formatDue(s: string | null | undefined, now: Date = today()): string | null {
  const d = fromISO(s);
  if (!d) return null;
  const diff = differenceInCalendarDays(d, now);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  if (isSameMonth(d, now)) return format(d, "EEE d");
  if (d.getFullYear() === now.getFullYear()) return format(d, "d MMM");
  return format(d, "d MMM yyyy");
}

export type DueState = "none" | "overdue" | "soon" | "normal" | "done";

export function dueState(due: string | null | undefined, status: string, now: Date = today()): DueState {
  if (!due) return "none";
  if (status === "done") return "done";
  const d = fromISO(due);
  if (!d) return "normal";
  if (isBefore(d, now)) return "overdue";
  if (differenceInCalendarDays(d, now) <= 2) return "soon";
  return "normal";
}

export function isOverdue(due: string | null | undefined, status: string): boolean {
  return dueState(due, status) === "overdue";
}

/** Format minutes as "1h 30m", "45m", "2h". */
export function formatMinutes(m: number | null | undefined): string | null {
  if (m == null || m <= 0) return null;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h && mm) return `${h}h ${mm}m`;
  if (h) return `${h}h`;
  return `${mm}m`;
}

/** Parse "1h 30m", "90", "2.5h" → minutes (null if empty / invalid). */
export function parseMinutes(s: string): number | null | undefined {
  const t = s.trim().toLowerCase();
  if (!t) return null;
  const m = /^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+)\s*m?|)$/.exec(t);
  if (!m || (!m[1] && !m[2])) return undefined;
  const h = m[1] ? Number.parseFloat(m[1]) : 0;
  const mm = m[2] ? Number.parseInt(m[2], 10) : 0;
  return Math.round(h * 60 + mm);
}

export function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return isToday(d) ? `Today ${format(d, "HH:mm")}` : format(d, "d MMM yyyy, HH:mm");
}

// ------------------------------------------------------------------ timeline

export interface DayCell {
  date: Date;
  iso: string;
}

export function daysInRange(start: Date, end: Date): DayCell[] {
  const out: DayCell[] = [];
  for (let d = start; !isAfter(d, end); d = addDays(d, 1)) out.push({ date: d, iso: toISO(d) });
  return out;
}

export function startOfBand(d: Date): Date {
  return startOfWeek(d, { weekStartsOn: 1 });
}

export function monthBands(days: DayCell[]): { label: string; start: number; span: number }[] {
  const bands: { label: string; start: number; span: number }[] = [];
  let lastKey = "";
  days.forEach((c, i) => {
    const key = format(c.date, "yyyy-MM");
    const last = bands[bands.length - 1];
    if (last && lastKey === key) last.span += 1;
    else {
      lastKey = key;
      bands.push({ label: format(c.date, "MMM yyyy"), start: i, span: 1 });
    }
  });
  return bands;
}

export function isWeekend(d: Date): boolean {
  const w = d.getDay();
  return w === 0 || w === 6;
}

/** Inclusive day offset between two ISO dates (b - a). */
export function dayDiff(a: string, b: string): number {
  const da = fromISO(a);
  const db = fromISO(b);
  if (!da || !db) return 0;
  return differenceInCalendarDays(db, da);
}

export { format, isSameDay, isSameMonth, startOfMonth };
