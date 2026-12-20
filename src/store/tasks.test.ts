import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../lib/api.ts";
import type { Task, TaskResult, UpdateTaskResult } from "../lib/types.ts";
import { useTasks } from "./tasks.ts";

function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    parentId: null,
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

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let queued microtasks (the mutation queue) run. */
const tick = () => new Promise((r) => setTimeout(r, 0));

function seed(tasks: Task[]) {
  const byId: Record<string, Task> = {};
  const children: Record<string, string[]> = { root: [] };
  for (const t of tasks) {
    byId[t.id] = t;
    const k = t.parentId ?? "root";
    if (!children[k]) children[k] = [];
    (children[k] as string[]).push(t.id);
  }
  useTasks.setState({ byId, children, loaded: true });
}

test("write RPCs run in submission order and stale replies never clobber newer edits", async () => {
  const a = task("a");
  seed([a]);
  const calls: string[] = [];
  const pending: Deferred<UpdateTaskResult>[] = [];
  api.updateTask = (_id, patch) => {
    calls.push(String(patch.title));
    const d = deferred<UpdateTaskResult>();
    pending.push(d);
    return d.promise;
  };

  const p1 = useTasks.getState().update("a", { title: "one" });
  const p2 = useTasks.getState().update("a", { title: "two" });
  const p3 = useTasks.getState().update("a", { title: "three" });
  // Optimistic state is the newest edit immediately.
  assert.equal(useTasks.getState().byId.a?.title, "three");

  await tick();
  // Only the first RPC has started; the rest wait in the queue.
  assert.deepEqual(calls, ["one"]);

  pending[0]?.resolve({ task: { ...a, title: "one" }, changed: [] });
  await tick();
  assert.deepEqual(calls, ["one", "two"]);
  assert.equal(useTasks.getState().byId.a?.title, "three");

  pending[1]?.resolve({ task: { ...a, title: "two" }, changed: [] });
  await tick();
  assert.deepEqual(calls, ["one", "two", "three"]);
  assert.equal(useTasks.getState().byId.a?.title, "three");

  pending[2]?.resolve({ task: { ...a, title: "three" }, changed: [] });
  await Promise.all([p1, p2, p3]);
  assert.equal(useTasks.getState().byId.a?.title, "three");
});

test("a slow update reply does not resurrect a task deleted behind it", async () => {
  const a = task("a");
  seed([a]);
  const upd = deferred<UpdateTaskResult>();
  const del = deferred<string[]>();
  const order: string[] = [];
  api.updateTask = () => {
    order.push("update");
    return upd.promise;
  };
  api.deleteTask = () => {
    order.push("delete");
    return del.promise;
  };

  const updated = useTasks.getState().update("a", { title: "edited" });
  const removed = useTasks.getState().remove("a");
  assert.equal(useTasks.getState().byId.a, undefined);

  await tick();
  assert.deepEqual(order, ["update"]);

  upd.resolve({ task: { ...a, title: "edited" }, changed: [] });
  await tick();
  // The update's reply landed after the optimistic delete: no resurrection,
  // and the delete RPC now runs.
  assert.equal(useTasks.getState().byId.a, undefined);
  assert.deepEqual(order, ["update", "delete"]);

  del.resolve(["a"]);
  await updated;
  assert.deepEqual(await removed, ["a"]);
  assert.equal(useTasks.getState().byId.a, undefined);
});

test("a failed mutation settles its queue slot and the next write still runs", async () => {
  const a = task("a");
  seed([a]);
  const pending: Deferred<UpdateTaskResult>[] = [];
  api.updateTask = () => {
    const d = deferred<UpdateTaskResult>();
    pending.push(d);
    return d.promise;
  };

  const p1 = useTasks.getState().update("a", { title: "bad" });
  const p2 = useTasks.getState().update("a", { title: "good" });
  const rejected = assert.rejects(p1, /boom/);

  await tick();
  pending[0]?.reject(new Error("boom"));
  await rejected;
  await tick();
  // The queue moved on, and the newer optimistic edit was not rolled back.
  assert.equal(pending.length, 2);
  assert.equal(useTasks.getState().byId.a?.title, "good");

  pending[1]?.resolve({ task: { ...a, title: "good" }, changed: [] });
  await p2;
  assert.equal(useTasks.getState().byId.a?.title, "good");
});

test("applyResult never lets keyUpdates overwrite the result task's own key", () => {
  const a = task("a", { orderKey: "U" });
  const b = task("b", { orderKey: "V" });
  seed([a, b]);

  const result: TaskResult = {
    task: { ...a, orderKey: "W" },
    keyUpdates: [
      { id: "a", orderKey: "U" },
      { id: "b", orderKey: "X" },
    ],
    changed: [],
  };
  useTasks.getState().applyResult(result);

  assert.equal(useTasks.getState().byId.a?.orderKey, "W");
  assert.equal(useTasks.getState().byId.b?.orderKey, "X");
  assert.deepEqual(useTasks.getState().children.root, ["a", "b"]);
});

test("a load snapshot does not revert a task with a mutation in flight", async () => {
  const a = task("a");
  seed([a]);
  const upd = deferred<UpdateTaskResult>();
  api.updateTask = () => upd.promise;
  api.listTasks = async () => [{ ...a, title: "stale from server" }];

  const p = useTasks.getState().update("a", { title: "fresh" });
  await tick();
  await useTasks.getState().load();
  assert.equal(useTasks.getState().byId.a?.title, "fresh");

  upd.resolve({ task: { ...a, title: "fresh" }, changed: [] });
  await p;
  assert.equal(useTasks.getState().byId.a?.title, "fresh");
});
