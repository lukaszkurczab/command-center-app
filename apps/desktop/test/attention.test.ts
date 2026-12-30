import type { ProjectsGithub, RunSummary } from "@command-center/contracts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { attention, ciFixOrder, toCheck } from "../src/attention.ts";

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
  assert.equal(result.items[2]!.action, "Scal lub odrzuć", "looking at the changes does not settle them");
  const many = attention({ runs: Array.from({ length: 9 }, (_, i) => run(`r${i}`, { plan: plan({ changed: true }) })), github: [], limit: null, events: [], now, projects: [{ name: "P", waiting: ["a", "b", "c"] }] });
  assert.deepEqual([many.items.length, many.more], [7, 3]);
  assert.deepEqual(many.counts, [{ label: "Odbiór", tone: "wait", count: 9 }, { label: "Decyzja", tone: "wait", count: 3 }], "the tiles count all of it, also what the list cuts");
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
  assert.deepEqual(labels({ state: "passed", owner: ["telefon"] }, { delivery: "pushed" }), [], "these are on the list of things to check");
});

test("a discarded run asks for nothing, an unchecked audit still does", () => {
  const labels = (change: object) =>
    attention({ runs: [run("r", { worktreePath: null, plan: plan({ changed: true, ...change }) })], github: [], limit: null, events: [], now }).items.map((i) => i.label);
  const review = (state: string) => ({ review: { state, gaps: ["x"], owner: [] } });
  for (const change of [{}, review("gaps"), review("error"), { verification: "failed" }]) assert.deepEqual(labels(change), []);
  assert.deepEqual(labels({ changed: false, ...review("error") }), ["Kontrola"]);
});

test("what a vault's start page says waits for the owner is one line per project", () => {
  const projects = [{ name: "Szklarnia", waiting: ["Marka", "Licencja"] }, { name: "Cichy", waiting: [] }, { name: "Zielnik", waiting: ["Cena"] }];
  const { items } = attention({ runs: [], github: [], limit: null, events: [], now, projects });
  assert.deepEqual(items.map((i) => [i.label, i.title, i.detail, i.target]), [
    ["Decyzja", "Marka", "Szklarnia · i jeszcze 1", { kind: "project", name: "Szklarnia" }],
    ["Decyzja", "Cena", "Zielnik", { kind: "project", name: "Zielnik" }],
  ]);
});

test("seven at most, the rest is counted", () => {
  const runs = Array.from({ length: 10 }, (_, i) => run(`r${i}`, { status: "failed" }));
  const result = attention({ runs, github: [], limit: null, events: [], now });
  assert.deepEqual([result.items.length, result.more], [7, 3]);
});

test("what only the owner can check is one list per project, from delivered work and from the vault", () => {
  const work = (id: string, name: string, change: object) => run(id, { repositoryName: name, plan: plan({ review: { state: "passed", gaps: [], owner: ["telefon"] }, ...change }) });
  const list = toCheck([work("a", "P", { delivery: "merged" }), work("not-delivered", "P", {}), work("b", "Q", { delivery: "pushed" })], [{ name: "P", deviceChecks: ["VoiceOver"] }, { name: "R", deviceChecks: [] }]);
  assert.deepEqual(list.map((g) => [g.project, g.runs.map((r) => r.id), g.vault]), [["P", ["a"], ["VoiceOver"]], ["Q", ["b"], []]]);
});

test("a reminder shows on its day and stays while overdue; one of a later day does not", () => {
  const reminder = (id: string, startAt: number) => ({ id, title: id, startAt });
  const day = 86_400_000;
  const { items } = attention({ runs: [], github: [], limit: null, events: [], now, reminders: [reminder("overdue", now - 2 * day), reminder("today", new Date(now).setHours(23, 59)), reminder("later", now + 2 * day)] });
  assert.deepEqual(items.map((i) => [i.title, i.tone, i.action]), [["overdue", "wait", "Zrobione"], ["today", "info", "Zrobione"]]);
});
