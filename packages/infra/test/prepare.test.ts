import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { defaultStages, eventRegistry } from "@command-center/contracts";
import { connectorsAsPlugins, connectorsGiven, connectorsMissing, connectorTools, grantsOf, pickedTask, type PluginInfo, pluginsNamed, prepareTask, readFollowUp, RunService, type TaskCandidate, taskTitle } from "@command-center/core";
import { installedPlugins, SqliteUnitOfWork, taskCandidates } from "../src/index.ts";
import { ids, store, tempDir, testClock } from "./helpers.ts";

const prepare = (order: string, plugins: PluginInfo[] = [], tasks: TaskCandidate[] = [], stages = defaultStages) =>
  prepareTask(order, { plugins: () => plugins, tasks: async () => tasks }, stages);

test("only enabled plugins are offered, and a run gets one only when the order names it", async (t) => {
  const home = tempDir(t);
  const path = join(home, "p");
  mkdirSync(join(path, ".claude-plugin"), { recursive: true });
  mkdirSync(join(home, "plugins"));
  writeFileSync(join(path, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "lazy", description: "small diffs" }));
  writeFileSync(join(home, "settings.json"), JSON.stringify({ enabledPlugins: { "lazy@m": true, "off@m": false } }));
  writeFileSync(join(home, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "lazy@m": [{ installPath: path }], "off@m": [{ installPath: path }] } }));
  const plugins = installedPlugins(home, join(home, "none"));
  assert.deepEqual(plugins.map((p) => [p.key, p.description]), [["lazy@m", "small diffs"]]);

  assert.deepEqual(await prepare("Użyj lazy i popraw tytuł", plugins), { task: null, title: null, prompt: null, plugins: ["lazy@m"], tasks: [], problems: [] });
  assert.equal(await prepare("popraw lazyload na ekranie startowym", plugins), null);
});

test("Haiku adds to the rules, is held to the app's own lists, and without it the rules decide (ADR-078)", async () => {
  const tasks = ["UI-1", "UI-2", "UI-3"].map((id) => ({ id, title: `T ${id}`, status: "w toku", prompt: `Karta ${id}` }));
  const plugins = [{ key: "expo@a", name: "expo", description: "" }, { key: "web@a", name: "web", description: "" }, { key: "third@a", name: "third", description: "" }];
  const questions: string[] = [];
  const run = (order: string, answer: unknown, stages = defaultStages, open = tasks) =>
    prepareTask(order, { plugins: () => plugins, tasks: async () => open }, stages, async (request) => {
      questions.push(request.prompt);
      if (answer instanceof Error) throw answer;
      return answer;
    });
  const answer = (kind: string, ids: string[], names: string[] = []) => ({ kind, tasks: ids, title: " Nowy \n tytuł ", plugins: names });

  const meant = await run("popraw ten ekran", answer("task", ["ui-2", "UI-99"]));
  assert.deepEqual([meant?.task, meant?.prompt, meant?.guess, meant?.tasks.map((t) => t.id)], [null, null, { kind: "task", proposed: 1 }, ["UI-2", "UI-1", "UI-3"]], "found by Haiku: waits for the click");
  const choice = await run("co dalej?", answer("choose", ["UI-3", "UI-1"], ["expo"]));
  assert.deepEqual([choice?.tasks, choice?.guess, choice?.plugins, choice?.open?.length], [[], undefined, ["expo@a"], 3], "points at the plan: the agent picks");
  assert.deepEqual(await run("dodaj motyw", answer("own", ["UI-1"], ["web", "nope", "expo", "third"])), { task: null, title: "Nowy tytuł", prompt: null, plugins: ["web@a", "expo@a", "third@a"], tasks: [], problems: [] });

  questions.length = 0;
  const named = await run("Wykonaj UI-1", { plugins: ["expo"] });
  assert.deepEqual([named?.task, named?.guess, named?.plugins], ["UI-1", undefined, ["expo@a"]], "named by its id: no click");
  assert.match(questions.join(), /Karta UI-1/);
  assert.equal(questions.length, 1);

  for (const broken of [new Error("late"), { kind: "task" }, "text"]) {
    const fallback = await run("popraw ten ekran", broken);
    assert.deepEqual([fallback?.prompt, fallback?.tasks, fallback?.problems.length], [null, [], 1]);
  }
  assert.equal(await run("popraw ten ekran", answer("task", ["UI-99"])), null, "an invented id counts as no answer");
  questions.length = 0;
  assert.deepEqual([(await run("Wykonaj następne zadanie", new Error("late")))?.problems, questions.length], [[], 0], "the rule is enough: no wait for Haiku");
  questions.length = 0;
  const off = { ...defaultStages, recognize: { ...defaultStages.recognize, smart: false }, plugins: { ...defaultStages.plugins, smart: false } };
  assert.equal(await run("popraw ten ekran", answer("task", ["UI-1"]), off), null);
  assert.equal(questions.length, 0);
});

test("a follow-up is read with the conversation, only adds, and goes on without Haiku (ADR-079)", async () => {
  const connectors = [{ name: "Expo", connected: true, config: {}, tools: [{ name: "build_list", readOnly: true }] }, { name: "Google Drive", connected: true, config: {}, tools: [] }];
  const plugins = [{ key: "expo@a", name: "expo", description: "" }, { key: "web@a", name: "web", description: "" }, ...connectorsAsPlugins(connectors)];
  const about = { order: "popraw ekran", recent: [{ from: "agent" as const, text: "Czy mam zmienić też kolor?" }], given: ["web@a"] };
  const prompts: string[] = [];
  const read = (text: string, answer: unknown, stages = defaultStages) => readFollowUp(text, about, () => plugins, stages, async ({ prompt }) => {
    prompts.push(prompt);
    if (answer instanceof Error) throw answer;
    return answer;
  });
  assert.deepEqual(await read("tak", { plugins: ["Expo (connector)", "made up"], newTopic: true }), { plugins: ["connector:Expo"], newTopic: true, problems: [] });
  assert.match(prompts.join(), /popraw ekran[\s\S]*Czy mam zmienić też kolor\?[\s\S]*tak/);
  const without = await read("zajrzyj do google drive", new Error("late"));
  assert.deepEqual([without.plugins, without.newTopic, without.problems.length], [["connector:Google Drive"], false, 1]);
  prompts.length = 0;
  const off = { ...defaultStages, recognize: { ...defaultStages.recognize, smart: false }, plugins: { ...defaultStages.plugins, smart: false } };
  assert.deepEqual([await read("tak", { plugins: ["web"], newTopic: true }, off), prompts.length], [{ plugins: [], newTopic: false, problems: [] }, 0]);

  assert.deepEqual(pluginsNamed("użyj Expo", plugins), ["expo@a", "connector:Expo"]);
  const keys = ["connector:Expo", "connector:Gmail", "expo@a"];
  assert.deepEqual([connectorsGiven(keys, connectors).map((c) => c.name), connectorsMissing(keys, connectors), [...connectorTools(connectors).keys()]], [["Expo"], ["Gmail"], ["mcp__account_Expo__build_list"]]);
});

test("plugins of the Claude app are added, without a second copy, and their absence hides nothing", (t) => {
  const home = tempDir(t);
  const make = (path: string, name: string, skill: boolean) => {
    mkdirSync(join(path, ".claude-plugin"), { recursive: true });
    writeFileSync(join(path, ".claude-plugin", "plugin.json"), JSON.stringify({ name, description: "d" }));
    mkdirSync(join(path, "skills"));
    writeFileSync(join(path, "skills", "stray.json"), "{}");
    if (skill) { mkdirSync(join(path, "skills", "one")); writeFileSync(join(path, "skills", "one", "SKILL.md"), ""); }
    return path;
  };
  mkdirSync(join(home, "plugins"));
  writeFileSync(join(home, "settings.json"), JSON.stringify({ enabledPlugins: { "both@m": true } }));
  writeFileSync(join(home, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "both@m": [{ installPath: make(join(home, "b"), "both", true) }] } }));
  const app = join(home, "app");
  const store = (user: string, lastUpdated: number, ids: [string, string, boolean][]) => {
    const rpm = join(app, "local-agent-mode-sessions", user, "org", "rpm");
    for (const [id, name, skill] of ids) make(join(rpm, id), name, skill);
    writeFileSync(join(rpm, "manifest.json"), JSON.stringify({ lastUpdated, plugins: [...ids.map(([id]) => ({ id })), { id: "../../x" }, { id: "gone" }] }));
  };
  store("old", 1, [["p_9", "stale", true]]);
  store("new", 2, [["p_1", "expo", true], ["p_2", "both", true], ["p_3", "connector-only", false]]);
  assert.deepEqual(installedPlugins(home, app).map((p) => [p.key, p.description]), [["both@m", "Skills: one. d"], ["expo@claude-app", "Skills: one. d"]]);
  writeFileSync(join(app, "local-agent-mode-sessions", "new", "org", "rpm", "manifest.json"), "{");
  assert.deepEqual(installedPlugins(home, app).map((p) => p.key), ["both@m"]);
});

test("a run keeps its plan, and the agent's steps replace the draft", (t) => {
  const uow = new SqliteUnitOfWork(store(t).ready().db, eventRegistry);
  const services = { uow, clock: testClock(), ids };
  const repositoryId = ids.next();
  uow.run((tx) => tx.repositories.insert({ id: repositoryId, projectId: null, provider: "local_git", name: "r", localPath: "/tmp/r", remoteUrl: null, externalId: null, defaultBranch: null, lastIndexedAt: null, lastCommitAt: null, createdAt: 1, updatedAt: 1, disconnectedAt: null, version: 1 }));
  const runs = new RunService(services);
  const made = runs.submit({ repositoryId, prompt: "zrób to", plan: { title: "Tytuł", summary: "s", plugins: ["lazy@m"], steps: [{ title: "a", status: "pending" }] } });
  assert.deepEqual([made.title, runs.plugins(made.id)], ["Tytuł", ["lazy@m"]]);
  runs.reportProgress(made.id, [{ title: "b", status: "done" }]);
  // Usage is counted per local day; a record of no run is not this app's.
  const day = 86_400_000, noon = new Date(2026, 11, 20, 12).getTime();
  const turn = { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, costMicros: 0, durationMs: 1 };
  uow.run((tx) => [noon, noon + 1, noon + day].forEach((measuredAt) => tx.runUsage.insert({ id: ids.next(), runId: made.id, measuredAt, ...turn })));
  assert.deepEqual(uow.run((tx) => tx.runUsage.daily(noon)), [{ day: "2026-12-20", tokens: 220 }, { day: "2026-12-21", tokens: 110 }]);
  assert.deepEqual(uow.run((tx) => tx.runUsage.daily(noon + 2)), [{ day: "2026-12-21", tokens: 110 }]);
  assert.deepEqual(runs.summary(made.id).plan, { summary: "s", plugins: ["lazy@m"], steps: [{ title: "b", status: "done" }] });
});

test("a transcript older than the retention is replaced by one note, once", (t) => {
  const { db } = store(t).ready();
  const clock = testClock();
  const services = { uow: new SqliteUnitOfWork(db, eventRegistry), clock, ids };
  const repositoryId = ids.next();
  services.uow.run((tx) => tx.repositories.insert({ id: repositoryId, projectId: null, provider: "local_git", name: "r", localPath: "/r", remoteUrl: null, externalId: null, defaultBranch: null, lastIndexedAt: null, lastCommitAt: null, createdAt: 1, updatedAt: 1, disconnectedAt: null, version: 1 }));
  const runs = new RunService(services);
  const { id } = runs.submit({ repositoryId, prompt: "sekretna treść" });
  runs.cancel(id);
  assert.equal(runs.purgeTranscripts(), 0);
  clock.time += 91 * 86_400_000;
  assert.equal(runs.purgeTranscripts(), 1);
  assert.deepEqual(runs.get(id).messages.map((m) => m.kind), ["system"]);
  assert.equal(runs.purgeTranscripts(), 0);
});

test("a preparation made after sending names the run, and a task stopped before Claude answered is not lost", (t) => {
  const uow = new SqliteUnitOfWork(store(t).ready().db, eventRegistry);
  const services = { uow, clock: testClock(), ids };
  const repositoryId = ids.next();
  uow.run((tx) => tx.repositories.insert({ id: repositoryId, projectId: null, provider: "local_git", name: "r", localPath: "/tmp/r", remoteUrl: null, externalId: null, defaultBranch: null, lastIndexedAt: null, lastCommitAt: null, createdAt: 1, updatedAt: 1, disconnectedAt: null, version: 1 }));
  const runs = new RunService(services);
  const { id } = runs.submit({ repositoryId, prompt: "zrób to" });
  runs.claimNext();
  runs.applyBrief(id, { task: null, title: "Tytuł", prompt: null, plugins: [], tasks: [], problems: [] }, { question: "które?", model: null });
  assert.deepEqual([runs.summary(id).title, runs.summary(id).status], ["Tytuł", "interrupted"]);
  const started = runs.answer(id, "to drugie", "opus");
  assert.deepEqual([started.status, started.model, started.plan?.ask], ["queued", "opus", undefined]);
  assert.equal(runs.asked(id), "zrób to\n\nPytanie: które?\nOdpowiedź: to drugie");
});

test("an order that names an open task gets its card, one that only points at the plan leaves the choice to the agent, the rest goes as written (ADR-076, ADR-080)", async (t) => {
  const vault = tempDir(t);
  const dir = join(vault, "Ogólne", "docs", "task-details");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "UI-70.md"), "---\nstatus: gotowe do startu\n---\n\n# UI-70 — Weak area review\n\nOpis.");
  writeFileSync(join(dir, "UI-64.md"), "---\nstatus: w toku\n---\n\n# UI-64 — Jeden wybór\n");
  writeFileSync(join(dir, "UI-1.md"), "---\nstatus: zamkniete\n---\n\n# UI-1 — Stare\n");
  const candidates = await taskCandidates(vault, (id) => id === "UI-64");
  assert.deepEqual(candidates.map((c) => c.id), ["UI-70"], "closed and taken tasks are not offered");

  const all = [...candidates, { id: "UI-7", title: "Napraw CI", status: "do zrobienia", prompt: "Zadanie UI-7: Napraw CI" }];
  for (const order of ["UI-70", "kontynuuj UI-70", "Wykonaj zadanie UI-70, ale bez zmian w API", "zrób ui-70."]) {
    const brief = await prepare(order, [], all);
    assert.equal(brief?.title, "Zadanie UI-70: Weak area review", order);
    assert.match(brief?.prompt ?? "", /Opis\.[\s\S]*AGENTS\.md/);
  }
  for (const order of ["Kontynuuj", "Wykonaj następne zadanie", "kontynuuj poprawki UI"]) {
    const brief = await prepare(order, [], all);
    assert.deepEqual([brief?.task, brief?.tasks, brief?.open], [null, [], [{ id: "UI-70", title: "Zadanie UI-70: Weak area review" }, { id: "UI-7", title: "Zadanie UI-7: Napraw CI" }]], order);
    assert.match(brief?.prompt ?? "", /UI-70, UI-7\./);
    assert.deepEqual(grantsOf(`${order}\n\n${brief?.prompt}`), { rerunCi: false, push: false }, "a title in the plan is not the owner's consent");
  }
  const asWritten = [
    "nie ruszaj UI-70", "zrób audyt po UI-70", "UI-70 i UI-7", "wykonaj UI-70 oraz UI-7", "kontynuuj UI-99", "UI-70 jest zepsute, sprawdź dlaczego",
    "Zadanie UI-70: Weak area review\n\nOpis.", "popraw tytuł na ekranie startowym", "kontynuuj poprawianie ekranu startowego tak, żeby tytuł się mieścił",
  ];
  for (const order of asWritten) assert.equal(await prepare(order, [], all), null, order);
  assert.equal(await prepare("kontynuuj", [], []), null, "nothing to pick from");

  const said = (text: string) => pickedTask(text, all)?.id;
  assert.deepEqual(["Zadanie: UI-70\nBo jest pierwsze.", "Czytam plan.\n\n**Zadanie:** `ui-7`.", "Zadanie: UI-99", "To zadanie: UI-70"].map(said), ["UI-70", "UI-7", undefined, undefined]);
});

test("the task the owner picks names the run and its card reaches the agent", async (t) => {
  const uow = new SqliteUnitOfWork(store(t).ready().db, eventRegistry);
  const repositoryId = ids.next();
  uow.run((tx) => tx.repositories.insert({ id: repositoryId, projectId: null, provider: "local_git", name: "r", localPath: "/tmp/r", remoteUrl: null, externalId: null, defaultBranch: null, lastIndexedAt: null, lastCommitAt: null, createdAt: 1, updatedAt: 1, disconnectedAt: null, version: 1 }));
  const runs = new RunService({ uow, clock: testClock(), ids });
  const task = { id: "UI-70", title: "Weak area review", status: "gotowe", prompt: "Zadanie UI-70: Weak area review\n\nOpis." };
  const { id } = runs.submit({ repositoryId, prompt: "kontynuuj" });
  runs.claimNext();
  const { prompt: _card, ...offered } = task;
  runs.applyBrief(id, { task: null, title: null, prompt: null, plugins: [], problems: [], tasks: [offered] }, { question: "Które?", model: null, tasks: [offered] });
  assert.deepEqual([runs.summary(id).status, runs.summary(id).title], ["interrupted", "kontynuuj"]);
  const started = runs.answer(id, " bez zmian w API ", "sonnet", { id: task.id, title: taskTitle(task, defaultStages.title), prompt: task.prompt });
  assert.deepEqual([started.status, started.title, started.plan?.ask, started.plan?.task], ["queued", "Zadanie UI-70: Weak area review", undefined, "UI-70"]);
  runs.setQuestion(id, "Które punkty?");
  assert.equal(runs.summary(id).plan?.question, "Które punkty?");
  runs.setQuestion(id, null); // the owner closes it without an answer
  assert.equal(runs.summary(id).plan?.question, undefined);
  assert.equal(runs.asked(id), "kontynuuj\n\nZadanie UI-70: Weak area review\n\nOpis.\n\nbez zmian w API");
});
