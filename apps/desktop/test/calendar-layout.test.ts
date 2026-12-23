import assert from "node:assert/strict";
import { test } from "node:test";
import { lanes } from "../src/calendar-layout.ts";

test("overlapping entries share the width, separate ones keep all of it", () => {
  const out = lanes([{ startAt: 1, endAt: 4 }, { startAt: 2, endAt: 3 }, { startAt: 3, endAt: 5 }, { startAt: 6, endAt: 7 }]);
  assert.deepEqual(out.map((e) => [e.lane, e.lanes]), [[0, 2], [1, 2], [1, 2], [0, 1]]);
});
