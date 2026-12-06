import assert from "node:assert/strict";
import { test } from "node:test";
import { daysInRange, fromISO, monthBands } from "./dates.ts";

test("monthBands groups consecutive days of the same month", () => {
  const days = daysInRange(fromISO("2026-12-28") as Date, fromISO("2027-01-03") as Date);
  const bands = monthBands(days);
  assert.deepEqual(bands, [
    { label: "Dec 2026", start: 0, span: 4 },
    { label: "Jan 2027", start: 4, span: 3 },
  ]);
});
