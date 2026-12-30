import assert from "node:assert/strict";
import { test } from "node:test";
import { runMood, runStages, runTone, verdictOf } from "../src/texts.ts";

const states = (status: string, plan: object | null = {}) => runStages({ status, plan } as never).map((s) => s.state).join(" ");
const review = (state: string) => ({ state, gaps: [], owner: [] });

test("the steps of a run follow what is known about it, from the order to the merge", () => {
  assert.equal(states("queued"), "now todo todo todo todo");
  assert.equal(states("interrupted", { ask: { question: null } }), "wait todo todo todo todo");
  assert.equal(states("running"), "done now todo todo todo");
  assert.equal(states("awaiting_approval"), "done wait todo todo todo");
  assert.equal(states("failed"), "done bad todo todo todo");
  assert.equal(states("completed", { changed: true, review: review("running") }), "done done todo now todo");
  assert.equal(states("completed", { changed: true, verification: "failed", review: review("gaps") }), "done done bad bad todo");
  assert.equal(states("completed", { changed: true, verification: "passed", review: review("passed") }), "done done done done wait");
  assert.equal(states("completed", { changed: true, verification: "passed", review: review("passed"), delivery: "merged" }), "done done done done done");
  // A question to the owner holds the work, and an answer without changes ends after it.
  assert.equal(states("completed", { question: "Który?" }), "done wait");
  assert.equal(states("completed", null), "done done");
  assert.equal(runStages({ status: "completed", plan: { delivery: "pr" } }).at(-1)!.label, "PR");
});

test("amber is kept for what waits for the owner; work under way is cyan", () => {
  const run = (status: string, plan: object | null = null) => ({ status, plan }) as never;
  const both = (status: string, plan: object | null = null) => `${runTone(run(status, plan))} ${runMood(run(status, plan))}`;
  assert.equal(both("running"), "info live");
  assert.equal(both("awaiting_approval"), "wait wait");
  assert.equal(both("queued"), "undefined calm");
  assert.equal(both("completed", { changed: true, review: review("running") }), "info live");
  assert.equal(both("completed", { changed: true, verification: "passed", review: review("passed") }), "good wait");
  assert.equal(both("completed", { changed: true, verification: "passed", review: review("passed"), delivery: "merged" }), "good calm");
  assert.equal(both("completed", { design: "mockups" }), "good wait");
});

test("the verdict says ready only when nothing else is waited for", () => {
  const none = { testing: false, failed: false, refused: false };
  const done = (plan: object) => ({ status: "completed" as const, plan });
  assert.equal(verdictOf(done({}), none), "Gotowe do scalenia");
  assert.equal(verdictOf(done({ design: "rules" }), none), "Czeka na Twoją zgodę");
  assert.equal(verdictOf(done({ question: "Which one?" }), none), "Czeka na odpowiedź");
  assert.equal(verdictOf(done({}), { ...none, refused: true }), "Nie scalone");
  assert.equal(verdictOf(done({ question: "Which one?" }), { ...none, delivered: "pushed" }), "Scalone i wypchnięte");
});
