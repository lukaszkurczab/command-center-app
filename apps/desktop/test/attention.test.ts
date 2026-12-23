import type { ProjectsGithub, RunSummary } from "@command-center/contracts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { attention, ciFixOrder } from "../src/attention.ts";

const now = 1_800_000_000_000;
const run = (id: string, change: Partial<RunSummary>): RunSummary => ({ id, title: id, status: "completed", finishedAt: now - 1_000, worktreePath: "/w", plan: null, ...change }) as RunSummary;
const plan = (change: object) => ({ summary: "", steps: [], plugins: [], ...change });
const repo = (problem: string | null) => [{ name: "P", repos: [{ name: "app", path: "/a", problem, fetchedAt: now, prs: [], ci: [{ workflow: "CI", url: "u", status: "failed" as const, sha: "s", runId: 1, createdAt: now - 5_000 }] }] }] as ProjectsGithub;

test("urgent things come first, finished work without changes asks for nothing, stale CI is not shown", () => {
  const runs = [
    run("done-nothing", { plan: plan({ changed: false }) }),
    run("to-review", { plan: plan({ changed: true }) }),
    run("waiting", { status: "awaiting_approval", finishedAt: null }),
  ];
  const result = attention({ runs, github: repo(null), limit: null, events: [{ id: "e", title: "spotkanie", startAt: now + 600_000 }], now });
  assert.deepEqual(result.items.map((i) => i.label), ["Zgoda", "CI", "Odbiór", "Za chwilę"]);
  assert.equal(attention({ runs: [], github: repo("brak sieci"), limit: null, events: [], now }).items.length, 0);
});

test("red CI leaves the list once its fix is pushed, and returns when a newer run fails", () => {
  const labels = (change: Partial<RunSummary>) =>
    attention({ runs: [run("fix", { title: ciFixOrder("CI", "app"), plan: plan({ changed: true, delivery: "pushed" }), ...change })], github: repo(null), limit: null, events: [], now }).items.map((i) => i.label);
  assert.deepEqual(labels({}), []);
  assert.deepEqual(labels({ finishedAt: now - 9_000 }), ["CI"], "this failure came after the fix");
  assert.deepEqual(labels({ title: ciFixOrder("E2E", "app") }), ["CI"], "a fix of another workflow");
  assert.deepEqual(labels({ plan: plan({ changed: true, delivery: "merged" }) }), ["CI", "Wypchnij"], "not on GitHub yet");
});

test("a finished run with gaps, or without its check, is never offered as ready to merge", () => {
  const labels = (review: object, change: object = {}) =>
    attention({ runs: [run("r", { plan: plan({ changed: true, review: { gaps: [], owner: [], ...review }, ...change }) })], github: [], limit: null, events: [], now }).items.map((i) => i.label);
  assert.deepEqual(labels({ state: "running" }), []);
  assert.deepEqual(labels({ state: "gaps", gaps: ["x"] }), ["Braki"]);
  assert.deepEqual(labels({ state: "error" }), ["Kontrola"]);
  assert.deepEqual(labels({ state: "passed" }), ["Odbiór"]);
  assert.deepEqual(labels({ state: "passed", owner: ["telefon"] }, { delivery: "pushed" }), ["Do sprawdzenia"]);
});

test("seven at most, the rest is counted", () => {
  const runs = Array.from({ length: 10 }, (_, i) => run(`r${i}`, { status: "failed" }));
  const result = attention({ runs, github: [], limit: null, events: [], now });
  assert.deepEqual([result.items.length, result.more], [7, 3]);
});
