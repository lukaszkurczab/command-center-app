import type { RunSummary } from "@command-center/contracts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { runDuration } from "../src/metrics.ts";

const minute = 60_000;
const now = new Date(2026, 11, 19, 15).getTime();
const run = (change: Partial<RunSummary>): RunSummary => ({
  status: "completed", queuedAt: now - 10 * minute, startedAt: now - 9 * minute, finishedAt: now, workMs: 9 * minute, turnStartedAt: null,
  tokens: { input: 0, output: 0, source: "provider_reported" }, ...change,
}) as RunSummary;

test("a turn under way adds to the recorded ones; a run without any has no time", () => {
  assert.equal(runDuration(run({ workMs: 2 * minute, turnStartedAt: now - minute, finishedAt: null }), now), 3 * minute);
  assert.equal(runDuration(run({ workMs: 0 }), now), null);
});
