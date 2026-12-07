import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task } from "../lib/types.ts";
import { buildRows, completedRowIds, filterCounts, matchesFilter } from "./selectors.ts";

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

test("filters select top-level tasks and include their subtrees", () => {
  const soon = new Date(Date.now() + 2 * 24 * 3600 * 1000);
  const iso = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, "0")}-${String(soon.getDate()).padStart(2, "0")}`;

  // A due date on a subtask must not pull its parent into Upcoming.
  const deepDue = { ...byId, a1a: { ...A1A, dueDate: iso } };
  assert.equal(buildRows(deepDue, children, "upcoming", true, {}).length, 0);

  // A due date on the root selects the root and its visible subtree.
  const rootDue = { ...byId, a: { ...A, dueDate: iso } };
  const rows = buildRows(rootDue, children, "upcoming", true, {});
  assert.deepEqual(
    rows.map((r) => r.task.id),
    ["a", "a1", "a1a", "a2"],
  );
  const collapsedRows = buildRows(rootDue, children, "upcoming", true, { a: true });
  assert.deepEqual(
    collapsedRows.map((r) => r.task.id),
    ["a"],
  );
});

test("Completed selects done top-level tasks, not done subtasks", () => {
  // a2 is done but its parent a is open: the Completed view stays empty.
  const rows = buildRows(byId, children, "completed", false, {});
  assert.deepEqual(
    rows.map((r) => r.task.id),
    [],
  );

  // A done top-level task still appears with Show completed off.
  const doneRoot = { ...byId, d: task("d", null, "W", { status: "done" }) };
  const childrenWithD = { ...children, root: ["a", "b", "d"] };
  const rows2 = buildRows(doneRoot, childrenWithD, "completed", false, {});
  assert.deepEqual(
    rows2.map((r) => r.task.id),
    ["d"],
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

test("filter counts only look at top-level tasks", () => {
  // a2 is done but has a parent: the Completed badge must not count it.
  const counts = filterCounts(byId, true);
  assert.equal(counts.all, 2); // a, b
  assert.equal(counts.completed, 0);
  assert.equal(counts.noDate, 2);

  const doneTree = {
    ...byId,
    d: task("d", null, "W", { status: "done" }),
    d1: task("d1", "d", "U", { status: "done" }),
  };
  const withRoot = filterCounts(doneTree, true);
  assert.equal(withRoot.all, 3); // a, b, d
  assert.equal(withRoot.completed, 1); // d, not its child
});

test("matchesFilter basics", () => {
  assert.equal(matchesFilter(A2, "completed", true), true);
  assert.equal(matchesFilter(A2, "all", false), false);
  assert.equal(matchesFilter(A, "noDate", true), true);
  assert.equal(matchesFilter({ ...A, status: "inProgress" }, "inProgress", true), true);
});
