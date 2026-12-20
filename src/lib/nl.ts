import { addDays, addWeeks, differenceInCalendarDays, format, parse, startOfDay } from "date-fns";
import { today } from "./dates.ts";
import type { CreateTaskInput, Priority } from "./types";

export interface ParsedQuick {
  title: string;
  dueDate: string | null;
  priority: Priority | null;
}

const WEEKDAYS: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  thu: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const WD =
  "sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nes)?(?:day)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?";
const MONTHS =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

/** A date worth formatting as YYYY-MM-DD: valid, and within the four-digit years Go accepts. */
function isFormattable(d: Date | null): d is Date {
  return d !== null && !Number.isNaN(d.getTime()) && d.getFullYear() >= 1 && d.getFullYear() <= 9999;
}

/** Remove exactly the matched range (String.replace would hit the first look-alike). */
function cut(text: string, m: RegExpExecArray): string {
  const i = m.index ?? 0;
  return `${text.slice(0, i)} ${text.slice(i + m[0].length)}`;
}

function nextWeekday(name: string, now: Date, allowToday: boolean): Date | null {
  const target = WEEKDAYS[name.toLowerCase()];
  if (target === undefined) return null;
  let ahead = (target - now.getDay() + 7) % 7;
  if (ahead === 0 && !allowToday) ahead = 7;
  return addDays(now, ahead);
}

function buildDate(month: string, day: number, year: number, now: Date): Date | null {
  if (day < 1 || day > 31) return null;
  // date-fns's `LLLL` accepts "Sep" and "September" but not "Sept".
  const normMonth = month.toLowerCase() === "sept" ? "Sep" : month;
  const parsed = parse(`${normMonth} 1`, "LLLL d", now);
  if (Number.isNaN(parsed.getTime())) return null;
  const expectedMonth = parsed.getMonth();
  const d = new Date(year, expectedMonth, day);
  // Reject rollovers like "Feb 30" → Mar 2 or "Apr 31" → May 1.
  if (Number.isNaN(d.getTime()) || d.getMonth() !== expectedMonth || d.getDate() !== day) return null;
  // A date that already passed this year means next year.
  if (differenceInCalendarDays(d, now) < -7 && year === now.getFullYear()) {
    const next = new Date(year + 1, expectedMonth, day);
    if (next.getMonth() !== expectedMonth || next.getDate() !== day) return null;
    return startOfDay(next);
  }
  return startOfDay(d);
}

const MONTH_DATE_RE = new RegExp(
  `\\b(?:(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?|(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})(?:,?\\s*(\\d{4}))?)\\b`,
  "i",
);

function parseMonthDate(text: string, now: Date): Date | null {
  const m = MONTH_DATE_RE.exec(text);
  if (!m) return null;
  const year = m[3] ?? m[6];
  if (m[1])
    return buildDate(m[1], Number.parseInt(m[2] as string, 10), year ? Number(year) : now.getFullYear(), now);
  return buildDate(
    m[5] as string,
    Number.parseInt(m[4] as string, 10),
    year ? Number(year) : now.getFullYear(),
    now,
  );
}

/**
 * The task quick capture creates from a parse: always top-level, whatever
 * is selected in the app. Deliberate subtask actions elsewhere (the detail
 * panel, Shift+Enter in the list) set their own parent.
 */
export function quickCaptureInput(parsed: ParsedQuick): CreateTaskInput {
  return {
    parentId: null,
    title: parsed.title.trim(),
    dueDate: parsed.dueDate,
    priority: (parsed.priority ?? 0) as Priority,
  };
}

/**
 * Tiny natural-language parser for quick capture:
 *   "Call the bank tomorrow !high"  → due tomorrow, priority high
 *   "Submit report friday #medium"  → due next Friday, priority medium
 *   "Renew lease in 2 weeks"        → due +14 days
 *   "Pay taxes apr 15"              → due April 15
 */
export function parseQuickText(input: string, now: Date = today()): ParsedQuick {
  let title = input.replace(/\s+/g, " ").trim();
  let dueDate: string | null = null;
  let priority: Priority | null = null;

  // ---- priority: !high / #h / !3 …
  for (const [re, p] of [
    [/(?:^|\s)[#!](?:high|h|3)(?=\s|$|[,.!])/i, 3],
    [/(?:^|\s)[#!](?:medium|med|m|2)(?=\s|$|[,.!])/i, 2],
    [/(?:^|\s)[#!](?:low|l|1)(?=\s|$|[,.!])/i, 1],
  ] as const) {
    if (priority !== null) break;
    if (re.test(title)) {
      priority = p;
      title = title.replace(re, " ");
    }
  }

  // ---- ISO date
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(title);
  if (iso) {
    const y = Number.parseInt(iso[1] as string, 10);
    const mo = Number.parseInt(iso[2] as string, 10);
    const day = Number.parseInt(iso[3] as string, 10);
    const d = new Date(y, mo - 1, day);
    if (
      !Number.isNaN(d.getTime()) &&
      d.getFullYear() === y &&
      d.getMonth() === mo - 1 &&
      d.getDate() === day
    ) {
      dueDate = format(d, "yyyy-MM-dd");
      title = cut(title, iso);
    }
  }

  // ---- relative dates
  if (!dueDate) {
    const rules: { re: RegExp; fn: (m: RegExpExecArray) => Date | null }[] = [
      { re: /\b(?:today|tonight)\b/i, fn: () => now },
      { re: /\b(?:tomorrow|tmrw|tmr)\b/i, fn: () => addDays(now, 1) },
      { re: /\byesterday\b/i, fn: () => addDays(now, -1) },
      { re: /\bnext\s+week\b/i, fn: () => addWeeks(now, 1) },
      { re: /\bin\s+(\d+)\s*(?:days?|d)\b/i, fn: (m) => addDays(now, Number(m[1])) },
      { re: /\bin\s+(\d+)\s*(?:weeks?|w)\b/i, fn: (m) => addWeeks(now, Number(m[1])) },
      {
        re: new RegExp(`\\b(this|next|on|coming)\\s+(${WD})\\b`, "i"),
        fn: (m) => nextWeekday(m[2] as string, now, (m[1] as string).toLowerCase() !== "next"),
      },
      {
        re: new RegExp(`(?:^|\\s)(?:#\\s*)?(${WD})(?=\\s|$|[,.!])`, "i"),
        fn: (m) => nextWeekday(m[1] as string, now, false),
      },
    ];
    for (const rule of rules) {
      const m = rule.re.exec(title);
      if (!m) continue;
      const d = rule.fn(m);
      // Invalid Date is truthy: formatting it throws RangeError and would
      // crash the capture form's render. Skip out-of-range offsets too.
      if (!isFormattable(d)) continue;
      dueDate = format(d, "yyyy-MM-dd");
      title = cut(title, m);
      break;
    }
  }

  // ---- "apr 15", "15 apr", "Aug 3 2027"
  if (!dueDate) {
    const d = parseMonthDate(title, now);
    if (isFormattable(d)) {
      dueDate = format(d, "yyyy-MM-dd");
      const mm = MONTH_DATE_RE.exec(title);
      title = mm ? cut(title, mm) : title;
    }
  }

  title = title
    .replace(/\s+([,.!?;:]+)/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!title) title = input.trim();
  return { title, dueDate, priority };
}
