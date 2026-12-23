// Helper jobs over RPC: real runtime process, recorded Ollama.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { type FakeOllama, fakeOllama } from "../support/fake-ollama.ts";
import { killQuietly, waitFor, waitForExit } from "../support/processes.ts";
import { dataDir, start } from "../support/runtime.ts";

const text = (value: string) => ({ kind: "text", text: value });

async function setup(t: TestContext, directory = dataDir(t), ollama?: FakeOllama) {
  const fake = ollama ?? (await fakeOllama(t));
  const r = await start(t, directory, "runtime.ready", { COMMAND_CENTER_TEST_OLLAMA_PORT: String(fake.port) });
  const status = async (id: string, expected: string) => {
    for (const deadline = Date.now() + 10_000; ; ) {
      const job = await r.call("jobs.get", { id });
      if (job.status === expected) return job;
      if (Date.now() > deadline) throw new Error(`Job is ${job.status}, not ${expected}\n${r.log()}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const submit = (task: string, params: object = {}) => r.call("jobs.submit", { task, source: text("ERROR x\nProcess exited with code 3"), ...params });
  return { ...r, ollama: fake, status, submit, directory };
}

test("every helper task runs end to end; router decision, facts and measured calls are visible", async (t) => {
  const r = await setup(t);
  assert.deepEqual((await r.call("router.preview", { task: "classify" })).provider, "ollama");
  await waitFor("ollama", () => r.messages.find((m) => m.method === "ollama.statusChanged" && m.params.status === "connected"));
  const repository = join(r.directory, "repo");
  mkdirSync(repository);
  execFileSync("/usr/bin/git", ["init", "-q", repository]);
  writeFileSync(join(repository, "new file.ts"), "x");
  const { id: repositoryId } = await r.call("repositories.connect", { path: repository });

  const context = await r.submit("summarize_context", { source: text("ERROR x\nnoise\n".repeat(3_000)) });
  assert.equal(context.status, "queued");
  const done = await r.status(context.id, "completed");
  assert.deepEqual([done.routing.rule, done.inputShortened, done.facts.problems[0].count, done.usage.source], ["local_helper_task", true, 3_000, "local_runtime"]);
  assert.match(done.result.output.summary, /Node/);
  assert.equal((await r.status((await r.submit("classify")).id, "completed")).result.output.kind, "extraction");

  const run = await r.status((await r.submit("summarize_run", { repositoryId })).id, "completed");
  assert.deepEqual(run.facts.exitCodes.map((e: any) => e.code), [3]);
  assert.deepEqual(run.result.changes, [{ path: "new file.ts", status: "added", what: null }]);
  assert.match(r.ollama.requests.at(-1).messages[1].content, /added new file\.ts/);

  const stats = await r.call("ollama.stats");
  assert.deepEqual([stats.calls, stats.failures], [3, 0]);
  assert.ok(stats.inputTokens > 0);
  assert.equal(r.ollama.paths.has("/api/pull"), false, "models are never downloaded");
});

test("cancel and override stop a generation that is under way", async (t) => {
  const r = await setup(t);
  r.ollama.chat = ["hang", "hang"];
  const first = await r.submit("summarize_context");
  await r.status(first.id, "running");
  assert.equal((await r.call("jobs.cancel", { id: first.id })).status, "cancelled");
  await waitFor("abort", () => r.ollama.aborted === 1);
  const second = await r.submit("classify");
  await r.status(second.id, "running");
  const rerouted = await r.call("jobs.reroute", { id: second.id, provider: "claude_code" });
  assert.deepEqual([rerouted.status, rerouted.routing.decidedBy, rerouted.escalation.status], ["awaiting_claude", "user", "pending"]);
  await waitFor("abort", () => r.ollama.aborted === 2);
  const refused = await r.request("jobs.cancel", { id: first.id });
  assert.equal(refused.error.data.code, "INVALID_TRANSITION");
});

test("jobs wait for a missing Ollama and run as soon as it is back", async (t) => {
  const ollama = await fakeOllama(t);
  await ollama.stop();
  const r = await setup(t, dataDir(t), ollama);
  const job = await r.submit("classify");
  assert.deepEqual([(await r.call("ollama.check")).status, (await r.call("jobs.get", { id: job.id })).status], ["disconnected", "queued"]);
  await ollama.start();
  assert.equal((await r.call("ollama.check")).status, "connected");
  await r.status(job.id, "completed");
  await r.call("settings.update", { ollamaModel: "other:1b" });
  const status = await r.call("ollama.check");
  assert.deepEqual([status.reason, status.usable], ["model_missing", false]);
  const changed = await r.request("jobs.submit", { task: "classify", source: { kind: "file", path: "/nope" } });
  assert.equal(changed.error.data.details.reason, "file_not_found");
  assert.match(r.log(), /file_not_found/);
});

test("running jobs survive an orderly exit and kill -9", async (t) => {
  const directory = dataDir(t);
  const ollama = await fakeOllama(t);
  ollama.chat = ["hang", "hang"];
  const first = await setup(t, directory, ollama);
  const { id } = await first.submit("summarize_context");
  await first.status(id, "running");
  const startedAt = Date.now();
  await first.call("runtime.shutdown");
  assert.deepEqual(await waitForExit([first.pid, first.hostPid]), []);
  assert.ok(Date.now() - startedAt < 2_000, "a generation does not delay the exit");
  await waitFor("abort", () => ollama.aborted === 1);

  const second = await setup(t, directory, ollama);
  await second.status(id, "running");
  killQuietly(second.hostPid);
  killQuietly(second.pid);
  await waitForExit([second.pid, second.hostPid]);
  const third = await setup(t, directory, ollama);
  assert.equal((await third.status(id, "completed")).routingHistory.length, 1);
});

test("a restored backup brings its jobs back while one is running", async (t) => {
  const r = await setup(t);
  r.ollama.chat = ["hang"];
  const { id } = await r.submit("classify");
  await r.status(id, "running");
  const { fileName } = await r.call("backups.create");
  await r.call("jobs.cancel", { id });
  await r.call("backups.restore", { fileName });
  await r.status(id, "completed"); // it was running when the backup was made
});

test("old content is deleted at the start", async (t) => {
  const first = await setup(t);
  const { id } = await first.submit("classify");
  await first.status(id, "completed");
  await first.call("runtime.shutdown");
  await waitForExit([first.pid]);
  const db = new DatabaseSync(join(first.directory, "data/command-center.db"));
  db.exec("UPDATE ollama_jobs SET queued_at = queued_at - 31 * 86400000");
  db.close();

  const second = await setup(t, first.directory, first.ollama);
  const purged = await second.call("jobs.get", { id });
  assert.deepEqual([purged.status, purged.title, purged.result, purged.usage.source], ["completed", "", null, "local_runtime"]);
  assert.ok(purged.contentPurgedAt > 0);
  assert.match(second.log(), /job content purged/);
});
