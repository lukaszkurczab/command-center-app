import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunSummary } from "@command-center/contracts";
import { byNeed, courseLead, leadRun, writingMood, writingText } from "../src/workflow-lead.ts";

const run = (id: string, status: RunSummary["status"], plan: object | null = null) => ({ id, status, plan }) as unknown as RunSummary;

test("what is not saved goes before how a run ends", () => {
  const calm = { unsaved: [], broken: [], checked: true, autoMerge: true };
  assert.equal(courseLead(calm).title, "Praca bez braków scala się sama");
  assert.equal(courseLead({ ...calm, autoMerge: false }).title, "Praca czeka na Twoje scalenie");
  assert.equal(courseLead({ ...calm, autoMerge: null }).title, "Od polecenia do scalenia", "a setting that was not read is not guessed");
  assert.equal(courseLead({ ...calm, checked: false }).title, "Nic nie scala się samo");
  assert.equal(courseLead({ ...calm, broken: ["Tytuł"] }).title, "Nieczytelne ustawienia: Tytuł");
  assert.equal(courseLead({ ...calm, broken: ["Tytuł"], unsaved: ["Model"] }).title, "Niezapisane zmiany: Model");
});

test("a shown flow is led only by its own run, and only when that one waits or failed", () => {
  const [working, failed, waiting] = [run("a", "running"), run("b", "failed"), run("c", "awaiting_approval")];
  assert.equal(leadRun(true, waiting, [])?.id, "c");
  assert.equal(leadRun(true, failed, [waiting])?.id, "b", "another flow's run does not take its place");
  assert.equal(leadRun(true, working, [waiting]), null);
  assert.equal(leadRun(true, null, [waiting, failed]), null);
});

test("with no flow to show, the run that needs the owner most leads", () => {
  const [working, failed, waiting] = [run("a", "running"), run("b", "failed"), run("c", "awaiting_approval")];
  assert.deepEqual(byNeed([working, failed, waiting]).map((r) => r.id), ["c", "b", "a"]);
  assert.equal(leadRun(false, null, [working, failed, waiting])?.id, "c");
  assert.equal(leadRun(false, null, [working])?.id, "a");
  assert.equal(leadRun(false, null, []), null);
});

test("a finished run that asks is not called finished without a flow", () => {
  assert.equal(writingText(run("a", "completed")), "Skończone bez zapisanego przepływu");
  assert.equal(writingText(run("a", "completed", { question: "Który ekran?" })), "Czeka na odpowiedź");
  assert.equal(writingMood(run("a", "completed", { changed: true })), "calm");
});
