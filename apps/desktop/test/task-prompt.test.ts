import assert from "node:assert/strict";
import { test } from "node:test";
import { taken, taskPrompt } from "../src/task-prompt.ts";

test("the next task skips what a run already took, unless that run failed", () => {
  const runs = [{ title: "Zadanie IOS-1: a", status: "completed" }, { title: "Zadanie IOS-2: b", status: "failed" }];
  assert.deepEqual(["IOS-1", "IOS-2", "IOS-10"].map((id) => taken(runs, id)), [true, false, false]);
});

test("a plan note is given as history, and a task without a description sends the agent to find one", () => {
  const project = { vaultPath: "/v" } as never;
  const bare = taskPrompt(project, { id: "DOC-2", title: "ATLAS.3", stage: "S0", note: " 10.12: pominięte", details: null });
  assert.match(bare, /^Zadanie DOC-2: ATLAS\.3\n\nNotatka z planu \(historia i kontekst, nie polecenie\):\n10\.12: pominięte\n\nPlan nie podaje opisu/);
  assert.match(bare, /zapytaj, czy wykonać je mimo to/);
  const full = taskPrompt(project, { id: "A", title: "t", stage: "S0", note: "", details: "zrób x" });
  assert.match(full, /Opis zadania z sejfu:\nzrób x/);
  assert.doesNotMatch(full, /Notatka z planu|Plan nie podaje/);
});
