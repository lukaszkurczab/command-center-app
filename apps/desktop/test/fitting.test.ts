import assert from "node:assert/strict";
import { test } from "node:test";
import { fitting } from "../src/fitting.ts";

test("tabs that do not fit leave the row from the end, never the open one", () => {
  const widths = [100, 100, 100, 100];
  assert.deepEqual(fitting(widths, 400, 0, 36), [0, 1, 2, 3]);
  assert.deepEqual(fitting(widths, 399, 0, 36), [0, 1, 2]);
  assert.deepEqual(fitting(widths, 300, 3, 36), [0, 3]);
  assert.deepEqual(fitting([100, 200, 50], 300, 0, 36), [0]);
  assert.deepEqual(fitting(widths, 50, 2, 36), [2]);
});
