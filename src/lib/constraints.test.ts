import assert from "node:assert/strict";
import { test } from "node:test";
import { canHaveSubtasks, dateBounds, dateInRange, subtaskDateViolation } from "./constraints.ts";

test("only top-level tasks can have subtasks", () => {
  assert.equal(canHaveSubtasks({ parentId: null }), true);
  assert.equal(canHaveSubtasks({ parentId: "p" }), false);
});

test("subtask dates are bounded by the parent window", () => {
  const parent = { startDate: "2026-05-10", dueDate: "2026-05-20" };
  assert.equal(subtaskDateViolation({ startDate: "2026-05-10", dueDate: "2026-05-20" }, parent), null);
  assert.match(subtaskDateViolation({ startDate: "2026-05-09", dueDate: null }, parent) ?? "", /start date/);
  assert.match(subtaskDateViolation({ startDate: null, dueDate: "2026-05-21" }, parent) ?? "", /due date/);
  // A missing date on either side imposes no bound.
  assert.equal(
    subtaskDateViolation({ startDate: "2020-01-01", dueDate: null }, { startDate: null, dueDate: null }),
    null,
  );
});

test("date bounds mirror the parent/child constraints", () => {
  const bounds = dateBounds({ startDate: "2026-05-10", dueDate: "2026-05-25" }, [
    { startDate: "2026-05-12", dueDate: "2026-05-18" },
    { startDate: "2026-05-15", dueDate: "2026-05-22" },
  ]);
  assert.deepEqual(bounds, {
    startMin: "2026-05-10",
    startMax: "2026-05-12",
    dueMin: "2026-05-22",
    dueMax: "2026-05-25",
  });
  assert.equal(dateInRange("2026-05-10", "2026-05-10", "2026-05-25"), true);
  assert.equal(dateInRange("2026-05-09", "2026-05-10", "2026-05-25"), false);
  assert.equal(dateInRange("2026-05-26", "2026-05-10", "2026-05-25"), false);
});
