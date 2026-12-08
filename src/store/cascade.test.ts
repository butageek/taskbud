import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task } from "../lib/types.ts";
import { applyStatusCascade, reopenDoneAncestors } from "./cascade.ts";

function task(id: string, parentId: string | null, extra: Partial<Task> = {}): Task {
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
    orderKey: "U",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    completedAt: null,
    ...extra,
  };
}

const NOW = "2026-05-01T12:00:00Z";

test("completing a parent cascades down and marks parents to collapse", () => {
  const byId = {
    p: task("p", null),
    a: task("a", "p"),
    b: task("b", "p", { status: "done", completedAt: "2026-01-02T00:00:00Z" }),
    a1: task("a1", "a"),
  };
  const children = { root: ["p"], p: ["a", "b"], a: ["a1"] };
  const nextP: Task = { ...byId.p, status: "done", completedAt: NOW, updatedAt: NOW };

  const res = applyStatusCascade(byId, children, "p", "todo", nextP, NOW);
  assert.equal(res.byId.p?.status, "done");
  assert.equal(res.byId.a?.status, "done");
  assert.equal(res.byId.a1?.status, "done");
  // Already-done sibling keeps its original completedAt.
  assert.equal(res.byId.b?.completedAt, "2026-01-02T00:00:00Z");
  assert.deepEqual(res.newlyDoneParents.sort(), ["a", "p"]);
  assert.deepEqual(res.reopenedParents, []);
});

test("completing the last open child completes and collapses its ancestors", () => {
  const byId = {
    p: task("p", null),
    a: task("a", "p", { status: "done", completedAt: "2026-01-02T00:00:00Z" }),
    b: task("b", "p"),
  };
  const children = { root: ["p"], p: ["a", "b"] };
  const nextB: Task = { ...byId.b, status: "done", completedAt: NOW, updatedAt: NOW };

  const res = applyStatusCascade(byId, children, "b", "todo", nextB, NOW);
  assert.equal(res.byId.p?.status, "done");
  assert.equal(res.byId.p?.completedAt, NOW);
  assert.deepEqual(res.newlyDoneParents, ["p"]);
});

test("reopening a child reopens its done ancestors and marks them to expand", () => {
  const byId = {
    p: task("p", null, { status: "done", completedAt: "2026-01-02T00:00:00Z" }),
    a: task("a", "p", { status: "done", completedAt: "2026-01-02T00:00:00Z" }),
    b: task("b", "p", { status: "done", completedAt: "2026-01-02T00:00:00Z" }),
  };
  const children = { root: ["p"], p: ["a", "b"] };
  const nextB: Task = { ...byId.b, status: "todo", completedAt: null, updatedAt: NOW };

  const res = applyStatusCascade(byId, children, "b", "done", nextB, NOW);
  assert.equal(res.byId.p?.status, "todo");
  assert.equal(res.byId.p?.completedAt, null);
  assert.equal(res.byId.a?.status, "done");
  assert.deepEqual(res.reopenedParents, ["p"]);
});

test("reopenDoneAncestors walks up until an open ancestor", () => {
  const byId = {
    gp: task("gp", null, { status: "done", completedAt: "2026-01-02T00:00:00Z" }),
    p: task("p", "gp", { status: "done", completedAt: "2026-01-02T00:00:00Z" }),
  };
  const reopened: string[] = [];
  reopenDoneAncestors(byId, "p", NOW, reopened);
  assert.equal(byId.p?.status, "todo");
  assert.equal(byId.gp?.status, "todo");
  assert.deepEqual(reopened, ["p", "gp"]);
});
