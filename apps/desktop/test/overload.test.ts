import assert from "node:assert/strict";
import { test } from "node:test";
import { busyHours } from "../src/overload.ts";

test("overlapping entries count once", () => {
  const h = (from: number, to: number) => ({ startAt: from * 3_600_000, endAt: to * 3_600_000 });
  assert.equal(busyHours([h(9, 11), h(10, 12), h(11, 11.5), h(14, 15)]), 4);
  assert.equal(busyHours([]), 0);
});
