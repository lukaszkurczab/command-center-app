import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultStages, emptyWorkflow, eventRegistry, resolveStages } from "@command-center/contracts";
import { AppError, prepareTask, tryStage, WorkflowService } from "@command-center/core";
import { migrations, schemaVersion, SqliteUnitOfWork } from "../src/index.ts";
import { ids, store, testClock } from "./helpers.ts";

const task = { id: "UI-70", title: "Weak area review", status: "gotowe", prompt: "karta" };
const sources = { plugins: () => [{ key: "lazy@m", name: "lazy", description: "" }], tasks: async () => [task] };
const with_ = (change: Partial<typeof defaultStages>) => ({ ...defaultStages, ...change });

test("only what differs from the level below is stored, so a project follows the common version in the rest (ADR-077)", (t) => {
  const { db } = store(t).ready();
  const workflow = new WorkflowService({ uow: new SqliteUnitOfWork(db, eventRegistry), clock: testClock(), ids });
  assert.deepEqual(workflow.get(), { version: 0, config: emptyWorkflow, versions: [], guesses: { task: { accepted: 0, total: 0 }, choose: { accepted: 0, total: 0 } } });
  workflow.save({ project: null, stage: "recognize", settings: { ...defaultStages.recognize, vagueWords: 7 }, basedOn: 0 });
  const saved = workflow.save({ project: "Demo", stage: "recognize", settings: { ...defaultStages.recognize, vagueWords: 7, maxOffered: 5 }, basedOn: 1 });
  assert.deepEqual(saved.config, { common: { recognize: { vagueWords: 7 } }, projects: { Demo: { recognize: { maxOffered: 5 } } } });
  workflow.save({ project: null, stage: "recognize", settings: { ...defaultStages.recognize, vagueWords: 3 }, basedOn: 2 });
  assert.deepEqual([workflow.stages("Demo").stages.recognize.vagueWords, workflow.stages("Demo").stages.recognize.maxOffered], [3, 5]);
  assert.equal(workflow.stages("Other").stages.recognize.maxOffered, 30);

  assert.deepEqual(workflow.save({ project: "Demo", stage: "recognize", settings: null, basedOn: 3 }).config.projects, {}, "back to the common version");
  const stale = (error: unknown) => error instanceof AppError && error.code === "CONFLICT";
  assert.throws(() => workflow.save({ project: null, stage: "plugins", settings: { enabled: false }, basedOn: 3 }), stale);
  assert.throws(() => workflow.save({ project: null, stage: "title", settings: { enabled: true, format: "bez pól" }, basedOn: 4 }), (error: unknown) => error instanceof AppError && error.code === "VALIDATION");

  const back = workflow.restore(2, 4);
  assert.deepEqual([back.version, back.config], [5, saved.config]);
  assert.deepEqual(workflow.restore(0, 5).config, emptyWorkflow);
  assert.equal(workflow.get().versions.length, 6, "restoring adds a version and removes none");
  assert.equal(db.get("SELECT count(*) AS n FROM audit_records WHERE action = 'workflow.saved'")!["n"], 6);
});

test("settings that no longer fit cost only their own stage", () => {
  const { stages, broken } = resolveStages({ common: { recognize: { maxOffered: "many" }, title: { format: "{id}" } }, projects: {} }, null);
  assert.deepEqual([broken, stages.recognize, stages.title.format], [["recognize"], defaultStages.recognize, "{id}"]);
});

test("the owner's check commands move from the settings into the check stage", (t) => {
  const s = store(t);
  const old = s.ready({ migrations: migrations.slice(0, 11) }).db;
  old.run("INSERT INTO application_settings (key, value_json, updated_at) VALUES ('checkCommands', ?, 5)", JSON.stringify({ "/r": ["pnpm check"] }));
  old.close();
  const { db } = s.ready();
  assert.equal(schemaVersion(db), migrations.length);
  const workflow = new WorkflowService({ uow: new SqliteUnitOfWork(db, eventRegistry), clock: testClock(), ids });
  assert.deepEqual([workflow.get().version, workflow.stages(null).stages.check], [1, { enabled: true, review: true, commands: { "/r": ["pnpm check"] } }]);
});

test("a stage that fails is reported and the others still run", async () => {
  const brief = await prepareTask("kontynuuj z lazy", { ...sources, tasks: async () => { throw new Error("brak sejfu"); } }, defaultStages);
  assert.deepEqual([brief?.plugins, brief?.task, brief?.tasks], [["lazy@m"], null, []]);
  assert.match(brief?.problems.join() ?? "", /Rozpoznanie zadania.*brak sejfu/);
});

test("each stage can be switched off or changed alone", async () => {
  const order = "wykonaj UI-70 z lazy";
  assert.deepEqual(await prepareTask(order, sources, with_({ title: { enabled: false, format: "{id}" } })), { task: "UI-70", title: null, prompt: "karta", plugins: ["lazy@m"], tasks: [], problems: [] });
  assert.equal((await prepareTask(order, sources, with_({ plugins: { enabled: false, smart: true, connectors: [] } })))?.title, "Zadanie UI-70: Weak area review");
  assert.equal((await prepareTask(order, sources, with_({ title: { enabled: true, format: "{title} ({id})" } })))?.title, "Weak area review (UI-70)");
  assert.deepEqual((await prepareTask(order, sources, with_({ recognize: { ...defaultStages.recognize, enabled: false } })))?.task, null);

  const words = with_({ recognize: { ...defaultStages.recognize, continueWords: ["lecimy (dalej)"], nextPhrases: [] } });
  assert.equal((await prepareTask("lecimy (dalej)", sources, words))?.open?.length, 1, "a word is a word, not a pattern");
  assert.equal(await prepareTask("kontynuuj", sources, words), null);
  assert.equal(await prepareTask("następne zadanie", sources, words), null, "an empty list matches nothing");
});

test("trying a change shows past orders before and after it and saves nothing", async () => {
  const orders = [{ order: "lecimy", project: "Demo", sources }, { order: "lecimy", project: null, sources }];
  const settings = { ...defaultStages.recognize, continueWords: ["lecimy"] };
  const trials = await tryStage(emptyWorkflow, { project: "Demo", stage: "recognize", settings }, orders);
  assert.deepEqual(trials, [{ order: "lecimy", project: "Demo", now: "idzie tak, jak napisane", tried: "Claude wybiera z planu" }]);
  assert.equal((await tryStage(emptyWorkflow, { project: null, stage: "recognize", settings }, orders)).length, 2);
});
