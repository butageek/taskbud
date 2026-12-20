import assert from "node:assert/strict";
import { test } from "node:test";
import { parseQuickText, quickCaptureInput } from "./nl.ts";

// 2026-08-05 is a Wednesday.
const now = new Date(2026, 7, 5);

test("extracts priority", () => {
  assert.deepEqual(parseQuickText("Call the bank !high", now), {
    title: "Call the bank",
    dueDate: null,
    priority: 3,
  });
  assert.equal(parseQuickText("Review PR #medium", now).priority, 2);
  assert.equal(parseQuickText("Reply to Sam !low", now).priority, 1);
  assert.equal(parseQuickText("No priority here", now).priority, null);
});

test("extracts relative dates", () => {
  assert.equal(parseQuickText("Submit report tomorrow", now).dueDate, "2026-08-06");
  assert.equal(parseQuickText("Submit report today", now).dueDate, "2026-08-05");
  assert.equal(parseQuickText("Renew lease in 2 weeks", now).dueDate, "2026-08-19");
  assert.equal(parseQuickText("Dentist in 3 days", now).dueDate, "2026-08-08");
  assert.equal(parseQuickText("Standup friday", now).dueDate, "2026-08-07");
  assert.equal(parseQuickText("Standup this wednesday", now).dueDate, "2026-08-05");
  assert.equal(parseQuickText("Standup next monday", now).dueDate, "2026-08-10");
  assert.equal(parseQuickText("Pay taxes apr 15", now).dueDate, "2027-04-15");
  assert.equal(parseQuickText("Launch 15 Aug", now).dueDate, "2026-08-15");
  assert.equal(parseQuickText("Launch Aug 3 2027", now).dueDate, "2027-08-03");
  assert.equal(parseQuickText("Launch Sept 10", now).dueDate, "2026-09-10");
  assert.equal(parseQuickText("Call 2026-12-24", now).dueDate, "2026-12-24");
  // "next <weekday>" on that same weekday must advance by 7 days, not resolve to today.
  assert.equal(parseQuickText("Standup next wednesday", now).dueDate, "2026-08-12");
  // Invalid calendar dates must not roll over into the next month.
  assert.equal(parseQuickText("Pay feb 30", now).dueDate, null);
  assert.equal(parseQuickText("Pay 2026-02-31", now).dueDate, null);
});

test("huge relative offsets are skipped instead of throwing Invalid time value", () => {
  assert.equal(parseQuickText("Task in 100000000 days", now).dueDate, null);
  assert.equal(parseQuickText("Task in 100000000 weeks", now).dueDate, null);
  // Past year 9999 would format as a five-digit year Go's parseDate rejects.
  assert.equal(parseQuickText("Task in 3000000 days", now).dueDate, null);
  assert.equal(parseQuickText("Task in 100000 days", now).dueDate, "2300-05-21");
});

test("quick capture input is always top-level, keeping parsed date and priority", () => {
  assert.deepEqual(quickCaptureInput(parseQuickText("Call the bank tomorrow !high", now)), {
    parentId: null,
    title: "Call the bank",
    dueDate: "2026-08-06",
    priority: 3,
  });
  assert.deepEqual(quickCaptureInput(parseQuickText("Just a task", now)), {
    parentId: null,
    title: "Just a task",
    dueDate: null,
    priority: 0,
  });
});

test("strips matched tokens from title and keeps words intact", () => {
  const r = parseQuickText("Read the tomorrowland spec tomorrow !high", now);
  assert.equal(r.title, "Read the tomorrowland spec");
  assert.equal(r.dueDate, "2026-08-06");
  assert.equal(r.priority, 3);
  assert.deepEqual(parseQuickText("Just a task", now), {
    title: "Just a task",
    dueDate: null,
    priority: null,
  });
  assert.equal(parseQuickText("monday", now).title, "monday");
});
