import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths, iso, lanes } from "../src/calendar-layout.ts";

test("overlapping entries share the width, separate ones keep all of it", () => {
  const out = lanes([{ startAt: 1, endAt: 4 }, { startAt: 2, endAt: 3 }, { startAt: 3, endAt: 5 }, { startAt: 6, endAt: 7 }]);
  assert.deepEqual(out.map((e) => [e.lane, e.lanes]), [[0, 2], [1, 2], [1, 2], [0, 1]]);
});

test("a jump by months or years keeps the day, or takes the last one of a shorter month", () => {
  const jump = (y: number, m: number, d: number, n: number) => iso(addMonths(new Date(y, m - 1, d), n));
  assert.deepEqual([jump(2026, 12, 27, 12), jump(2026, 12, 27, -12), jump(2027, 1, 31, 1), jump(2028, 2, 29, 12), jump(2026, 12, 31, 2)], ["2027-12-27", "2025-12-27", "2027-02-28", "2029-02-28", "2027-02-28"]);
});
