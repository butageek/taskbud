import type { Task } from "./types.ts";

/** Subtasks are one level deep: only a top-level task can be a parent. */
export function canHaveSubtasks(task: Pick<Task, "parentId">): boolean {
  return task.parentId === null;
}

/** Canonical YYYY-MM-DD strings sort lexicographically. */
export function compareISODates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface DateFields {
  startDate: string | null;
  dueDate: string | null;
}

/**
 * Returns the user-facing validation message when a subtask's dates fall
 * outside its parent's window, or null when they are compatible. A missing
 * date on either side imposes no bound.
 */
export function subtaskDateViolation(child: DateFields, parent: DateFields): string | null {
  if (child.startDate && parent.startDate && compareISODates(child.startDate, parent.startDate) < 0) {
    return "Subtask start date cannot be before parent start date";
  }
  if (child.dueDate && parent.dueDate && compareISODates(child.dueDate, parent.dueDate) > 0) {
    return "Subtask due date cannot be after parent due date";
  }
  return null;
}

export interface DateBounds {
  /** Earliest allowed start date (from the parent's start, if any). */
  startMin: string | null;
  /** Latest allowed start date (earliest child start, if any). */
  startMax: string | null;
  /** Earliest allowed due date (latest child due, if any). */
  dueMin: string | null;
  /** Latest allowed due date (from the parent's due, if any). */
  dueMax: string | null;
}

/**
 * Computes the date-picker bounds implied by the parent/child relationships:
 * a subtask starts no earlier than its parent and is due no later than its
 * parent, so a parent's own dates are bounded by its subtasks in turn.
 */
export function dateBounds(parent: DateFields | undefined, children: readonly DateFields[]): DateBounds {
  let startMax: string | null = null;
  let dueMin: string | null = null;
  for (const child of children) {
    if (child.startDate && (startMax === null || child.startDate < startMax)) startMax = child.startDate;
    if (child.dueDate && (dueMin === null || child.dueDate > dueMin)) dueMin = child.dueDate;
  }
  return {
    startMin: parent?.startDate ?? null,
    startMax,
    dueMin,
    dueMax: parent?.dueDate ?? null,
  };
}

export function dateInRange(iso: string, min: string | null, max: string | null): boolean {
  if (min !== null && iso < min) return false;
  if (max !== null && iso > max) return false;
  return true;
}
