import assert from "node:assert/strict";
import { test } from "node:test";
import { runsOn } from "../src/schedule.ts";

test("a schedule starts its task daily, on its weekdays (Monday is 1, Sunday 7) or on its days of the month", () => {
  const on = (repeat: "daily" | "week" | "month", days: number[]) => ({ enabled: true, time: "08:00", repeat, days, repositoryId: "r" });
  const sunday = new Date(2026, 11, 27), monday = new Date(2026, 11, 28);
  assert.equal(runsOn(on("daily", []), sunday), true);
  assert.deepEqual([sunday, monday].map((d) => runsOn(on("week", [1]), d)), [false, true]);
  assert.deepEqual([sunday, monday].map((d) => runsOn(on("week", [7]), d)), [true, false]);
  assert.deepEqual([sunday, monday].map((d) => runsOn(on("month", [1, 28]), d)), [false, true]);
});
