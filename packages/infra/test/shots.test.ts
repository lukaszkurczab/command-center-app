import assert from "node:assert/strict";
import { test } from "node:test";
import { Shots } from "../src/claude/shots.ts";
import { freeMemory } from "../src/system/memory.ts";
import { tempDir } from "./helpers.ts";

test("only the newest pictures of a run are kept and shown, and old runs are pruned", (t) => {
  const shots = new Shots(tempDir(t));
  for (let i = 1; i <= 25; i++) shots.add("run", { tool: "browser", text: "", png: "x" }, 1_000 + i);
  assert.deepEqual(shots.list("run").map((s) => s.at), [1025, 1024, 1023, 1022]);
  shots.prune(0);
  assert.equal(shots.list("run").length, 4);
  shots.prune(Date.now() + 60_000);
  assert.equal(shots.list("run").length, 0);
});

test("free memory is read from memory_pressure, or unknown", () => {
  assert.equal(freeMemory("The system has 1\nSystem-wide memory free percentage: 41%\n"), 41);
  assert.equal(freeMemory("nothing"), null);
});
