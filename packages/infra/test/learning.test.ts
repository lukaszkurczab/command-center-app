import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { gradeOf, nextTask, progress, reviewOn } from "@command-center/core";
import { runSuite, type Suite } from "../src/learning/sandbox.ts";
import { LearningStore } from "../src/learning/store.ts";
import { tempDir } from "./helpers.ts";

const suite: Suite = { entry: "twice", cases: [{ name: "jeden", args: [1], expected: 2 }, { name: "sekret", args: [21], expected: 42, hidden: true }] };

test("every published task: the reference passes and each wrong solution is caught", () => {
  execFileSync(process.execPath, [resolve("scripts/learning-install.ts"), "--check"], { stdio: "pipe" });
});

test("a solution is judged without ever seeing what is expected, and a hidden case says nothing about itself", async () => {
  assert.equal((await runSuite("function twice(n) { return n * 2 }", suite)).outcome, "passed");
  const report = await runSuite("function twice(n) { console.log('got', n); throw new Error('n=' + n) }", suite);
  assert.equal(report.outcome, "error");
  assert.deepEqual(report.cases[1], { name: "ukryty 1", hidden: true, passed: false, message: null });
  assert.equal(report.output, "got 1\n", "nothing printed during a hidden case is kept");
});

test("nothing of the machine is reachable, and loops and memory are cut off", async () => {
  for (const code of ["require('fs')", "process.env", "fetch('http://x')", "globalThis.process.exit(1)"]) {
    assert.equal((await runSuite(`function twice(n) { ${code}; return n * 2 }`, suite)).outcome, "error", code);
  }
  assert.equal((await runSuite("function twice() { for (;;) {} }", suite)).outcome, "timeout");
  assert.equal((await runSuite("function twice() { const a = []; for (;;) a.push('x'.repeat(1e6) + a.length) }", suite)).outcome, "memory");
});

test("the next task: due reviews first, then the current topic with its prerequisites done, and full help is never solo", () => {
  const task = (id: string, topic: string, difficulty: "easy" | "medium" = "easy", prerequisites: string[] = []) => ({ id, topic, difficulty, prerequisites });
  const tasks = [task("a", "Arrays"), task("b", "Arrays", "medium"), task("c", "Trees"), task("d", "Arrays", "easy", ["Trees"])];
  const now = new Date(2026, 11, 20, 12).getTime();
  const day = 86_400_000;
  assert.equal(nextTask(tasks, [], now).task!.id, "a");
  assert.equal(nextTask(tasks, [{ task: "a", at: now, grade: "solo" }], now).task!.id, "b", "same topic, prerequisites of d are not done");
  assert.equal(nextTask(tasks, [{ task: "c", at: now - 8 * day, grade: "solo" }], now).task!.id, "c", "its review is due");
  assert.equal(nextTask(tasks, [], now, ["a"]).task!.id, "c");
  assert.deepEqual([gradeOf(true, 0), gradeOf(true, 2), gradeOf(true, 5), gradeOf(false, 0)], ["solo", "little_help", "much_help", "failed"]);
  assert.equal(reviewOn([{ task: "a", at: now, grade: "failed" }]), "2026-12-21");
  assert.equal(reviewOn([{ task: "a", at: now, grade: "solo" }]), "2026-12-27");
  assert.equal(reviewOn([{ task: "a", at: now, grade: "solo" }, { task: "a", at: now, grade: "solo" }]), "2027-01-03");
  // Progress: the last attempt decides, topics keep the order of the tasks.
  assert.deepEqual(progress(tasks, [{ task: "b", at: now, grade: "failed" }, { task: "a", at: now, grade: "solo" }, { task: "a", at: now - day, grade: "failed" }]), {
    topics: [{ topic: "Arrays", tasks: ["solved", "tried", "new"] }, { topic: "Trees", tasks: ["new"] }],
    reviews: ["2026-12-21", "2026-12-27"],
  });
});

test("attempts are read back from their notes and never overwrite one; a broken task is named", (t) => {
  const root = tempDir(t);
  const store = new LearningStore({ vault: join(root, "vault"), data: join(root, "data") });
  const attempt = { task: "a", at: Date.UTC(2026, 11, 20, 10), grade: "solo" as const, help: 0, minutes: 5, code: "const s = `x`;", passed: 2, total: 2, mistake: "", lesson: "" };
  store.saveAttempt(attempt);
  assert.throws(() => store.saveAttempt(attempt), /EEXIST/);
  assert.deepEqual(store.attempts(), [{ task: "a", at: attempt.at, grade: "solo" }]);
  const folder = join(root, "vault", "Attempts", "2026");
  assert.match(readFileSync(join(folder, readdirSync(folder)[0]!), "utf8"), /const s = `x`;/);
  mkdirSync(join(root, "vault", "Tasks", "a"), { recursive: true });
  writeFileSync(join(root, "vault", "Tasks", "a", "Problem.md"), "---\nid: a\nstatus: ready\n---\n# A\n");
  assert.equal(store.tasks().tasks.length, 0);
  assert.equal(store.tasks().problems.length, 1);
  assert.throws(() => store.session("../x"), /Not a task id/);
});
