import { addDays, addWeeks, format, parse, startOfDay } from "date-fns";
import { today } from "./dates.ts";
import type { Priority } from "./types";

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
  const d = parse(`${month} 1`, "LLLL d", now);
  if (Number.isNaN(d.getTime())) return null;
  d.setFullYear(year);
  d.setDate(day);
  if (Number.isNaN(d.getTime())) return null;
  // A date that already passed this year means next year.
  if (d.getTime() < now.getTime() - 7 * 24 * 3600 * 1000 && year === now.getFullYear()) {
    d.setFullYear(year + 1);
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
    const d = new Date(`${iso[1]}-${iso[2]}-${iso[3]}T00:00:00`);
    if (!Number.isNaN(d.getTime())) {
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
        re: new RegExp(`\\b(?:this|next|on|coming)\\s+(${WD})\\b`, "i"),
        fn: (m) => nextWeekday(m[1] as string, now, true),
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
      if (!d) continue;
      dueDate = format(d, "yyyy-MM-dd");
      title = cut(title, m);
      break;
    }
  }

  // ---- "apr 15", "15 apr", "Aug 3 2027"
  if (!dueDate) {
    const d = parseMonthDate(title, now);
    if (d) {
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
