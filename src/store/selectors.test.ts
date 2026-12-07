import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task } from "../lib/types.ts";
import { buildRows, completedRowIds, matchesFilter } from "./selectors.ts";

function task(id: string, parentId: string | null, orderKey: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    parentId,
    title: id,
    notes: "",
    status: "todo",
    priority: 0,
    dueDate: null,
    startDate: null,
    estimateMinutes: null,
    orderKey,
    createdAt: "",
    updatedAt: "",
    completedAt: null,
    ...extra,
  };
}

// a ─┬─ a1 ─── a1a
//    └─ a2
// b
const A = task("a", null, "U");
const A1 = task("a1", "a", "U");
const A1A = task("a1a", "a1", "U");
const A2 = task("a2", "a", "V", { status: "done" });
const B = task("b", null, "V");
const byId: Record<string, Task> = { a: A, a1: A1, a1a: A1A, a2: A2, b: B };
const children = { root: ["a", "b"], a: ["a1", "a2"], a1: ["a1a"] };

test("flattens expanded tree with depths and expansion flags", () => {
  const rows = buildRows(byId, children, "all", true, {});
  assert.deepEqual(
    rows.map((r) => [r.task.id, r.depth, r.hasChildren, r.expanded]),
    [
      ["a", 0, true, true],
      ["a1", 1, true, true],
      ["a1a", 2, false, false],
      ["a2", 1, false, false],
      ["b", 0, false, false],
    ],
  );
});

test("collapsed parents hide their subtree", () => {
  const rows = buildRows(byId, children, "all", true, { a: true });
  assert.deepEqual(
    rows.map((r) => [r.task.id, r.expanded]),
    [
      ["a", false],
      ["b", false],
    ],
  );
});

test("filters keep ancestors of matching tasks and force-expand them", () => {
  const withDue = { ...byId, a1a: { ...A1A, dueDate: "2999-01-01" } };
  const today = new Date();
  const rows = buildRows(withDue, children, "upcoming", true, { a: true, a1: true });
  // due far in the future → not within 7 days → hidden
  assert.equal(rows.length, 0);

  const soon = new Date(today.getTime() + 2 * 24 * 3600 * 1000);
  const iso = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, "0")}-${String(soon.getDate()).padStart(2, "0")}`;
  const withSoon = { ...byId, a1a: { ...A1A, dueDate: iso } };
  const rows2 = buildRows(withSoon, children, "upcoming", true, { a: true, a1: true });
  assert.deepEqual(
    rows2.map((r) => [r.task.id, r.matchesFilter, r.expanded]),
    [
      ["a", false, true],
      ["a1", false, true],
      ["a1a", true, false],
    ],
  );
});

test("showCompleted=false hides done leaves; done parents stay as dimmed ancestors of open work", () => {
  const withKid = { ...byId, k: task("k", "a2", "U") };
  const ch = { ...children, a2: ["k"] };
  const rows = buildRows(withKid, ch, "all", false, {});
  assert.deepEqual(
    rows.map((r) => [r.task.id, r.matchesFilter]),
    [
      ["a", true],
      ["a1", true],
      ["a1a", true],
      ["a2", false], // done, kept only because it has an open child
      ["k", true],
      ["b", true],
    ],
  );
  const noKids = buildRows(byId, children, "all", false, {});
  assert.deepEqual(
    noKids.map((r) => r.task.id),
    ["a", "a1", "a1a", "b"],
  );
});

test("completedRowIds moves whole trees, never a subtask of an open parent", () => {
  // a2 is done but sits under an open parent: it must stay inline.
  const rows = buildRows(byId, children, "all", true, {});
  assert.deepEqual([...completedRowIds(rows, byId, children)], []);

  // A fully done top-level tree moves as a unit.
  const doneTree = {
    ...byId,
    d: task("d", null, "W", { status: "done" }),
    d1: task("d1", "d", "U", { status: "done" }),
    d2: task("d2", "d", "V", { status: "done" }),
  };
  const ch = { ...children, root: ["a", "b", "d"], d: ["d1", "d2"] };
  const all = buildRows(doneTree, ch, "all", true, {});
  assert.deepEqual([...completedRowIds(all, doneTree, ch)].sort(), ["d", "d1", "d2"]);

  // Reopening the root pulls the whole family back out of Completed.
  const reopened = { ...doneTree, d: { ...doneTree.d, status: "todo" as const } };
  const rows2 = buildRows(reopened, ch, "all", true, {});
  assert.deepEqual([...completedRowIds(rows2, reopened, ch)], []);
});

test("matchesFilter basics", () => {
  assert.equal(matchesFilter(A2, "completed", true), true);
  assert.equal(matchesFilter(A2, "all", false), false);
  assert.equal(matchesFilter(A, "noDate", true), true);
  assert.equal(matchesFilter({ ...A, status: "inProgress" }, "inProgress", true), true);
});
