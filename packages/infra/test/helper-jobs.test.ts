// Job queue, worker and monitor on a real SQLite store with a scripted model.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { eventRegistry, type JobDetail, type LocalModelStatus, type SubmitJob } from "@command-center/contracts";
import {
  AppError, type ChatAnswer, type ChatRequest, JobService, JobWorker, type LocalModel, LocalModelError, LocalModelMonitor,
} from "@command-center/core";
import { ConsumerRunner, inputReader, silentLogger, SqliteUnitOfWork } from "../src/index.ts";
import { ids, store, testClock } from "./helpers.ts";

const good = JSON.stringify({ summary: "s", key_facts: ["f"], files: [] });
type Step = string | Error | "hang" | ChatAnswer;

class ScriptedModel implements LocalModel {
  readonly testedVersion = "1.0";
  steps: Step[] = [];
  requests: ChatRequest[] = [];
  aborted = 0;
  reachable = true;
  models = ["m"];
  async version() { if (!this.reachable) throw new LocalModelError("unavailable", "down"); return "1.0"; }
  async listModels() { return this.models; }
  async loadedModels() { return []; }
  async unload() {}
  async describe(name: string) { return { name, contextWindow: 10, capabilities: [] }; }
  async chat(request: ChatRequest, signal: AbortSignal): Promise<ChatAnswer> {
    this.requests.push(request);
    const step = this.steps.shift() ?? good;
    if (step === "hang") {
      return new Promise((_, reject) => signal.addEventListener("abort", () => { this.aborted++; reject(new LocalModelError("unavailable", "aborted")); }));
    }
    if (step instanceof Error) throw step;
    if (typeof step === "object") return step;
    return { content: step, doneReason: "stop", timings: { loadMs: 2_000, promptMs: 3, evalMs: 4 }, usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, durationMs: 5 } };
  }
}

function setup(t: TestContext, s = store(t)) {
  const { db } = s.ready();
  const uow = new SqliteUnitOfWork(db, eventRegistry);
  const clock = testClock();
  const services = { uow, clock, ids };
  const model = new ScriptedModel();
  const statuses: LocalModelStatus[] = [];
  const monitor = new LocalModelMonitor(services, model, () => "m", (status) => statuses.push(status));
  const jobs = new JobService(services, inputReader, { changedFiles: async () => ({ files: [{ path: "a.ts", status: "added" }], omitted: 0 }) });
  const worker = new JobWorker({
    jobs, model, modelName: () => "m", isUsable: () => monitor.status.usable, onProviderLost: () => monitor.markLost(),
  });
  const consumers = new ConsumerRunner({ db, uow, consumers: [], clock, logger: silentLogger });
  consumers.start();
  t.after(() => consumers.stop());
  const submit = async (change: Partial<SubmitJob> = {}) =>
    (await jobs.submit({ task: "summarize_context", source: { kind: "text", text: "ERROR x\n".repeat(500) }, repositoryId: null, ...change })).id;
  /** Lets the worker finish everything it can do now. */
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };
  const run = async () => { await monitor.check(); worker.wake(); await settle(); };
  const events = () => db.all("SELECT event_type FROM events WHERE event_type LIKE 'helper.%' ORDER BY seq").map((r) => r["event_type"]);
  return { s, db, uow, clock, model, monitor, statuses, jobs, worker, submit, settle, run, events };
}
const states = (job: JobDetail) => [job.status, job.escalation?.status ?? null];
const refused = (code: string) => (e: unknown) => e instanceof AppError && e.code === code;

test("runs a job and keeps result and usage with their sources", async (t) => {
  const h = setup(t);
  const id = await h.submit();
  await h.run();
  const job = h.jobs.get(id);
  assert.deepEqual(states(job), ["completed", null]);
  assert.deepEqual(job.usage, { inputTokens: 100, outputTokens: 10, source: "local_runtime" });
  assert.equal(job.model, "m");
  assert.equal(job.facts.problems[0]!.count, 500);
  assert.deepEqual(h.events(), ["helper.job_queued", "helper.job_started", "helper.job_completed"]);
});

test("the event log never contains the input", async (t) => {
  const h = setup(t);
  await h.submit({ source: { kind: "text", text: "TOP-SECRET-VALUE" } });
  await h.run();
  assert.equal(JSON.stringify(h.db.all("SELECT payload_json FROM events")).includes("TOP-SECRET"), false);
});

test("invalid output is retried once with another seed, then fails with a proposal", async (t) => {
  const h = setup(t);
  h.model.steps = ["{", good, "{", "{}"];
  const first = await h.submit();
  const second = await h.submit();
  await h.run();
  assert.deepEqual([h.jobs.get(first).status, h.jobs.get(first).attempts], ["completed", 2]);
  assert.equal(h.jobs.get(first).usage!.inputTokens, 200, "the rejected attempt is counted too");
  const failed = h.jobs.get(second);
  assert.deepEqual([...states(failed), failed.failureCode, failed.escalation!.reason], ["failed", "pending", "INVALID_OUTPUT", "INVALID_OUTPUT"]);
  assert.equal(h.model.requests.length, 4);
  h.jobs.retry(second);
  h.worker.wake();
  await h.settle();
  assert.deepEqual(states(h.jobs.get(second)), ["completed", "dismissed"]);
  const seeds = h.model.requests.slice(2).map((r) => r.options.seed);
  assert.equal(new Set(seeds).size, seeds.length);
});

test("a refused request fails at once", async (t) => {
  const h = setup(t);
  h.model.steps = [new LocalModelError("failed", "HTTP 500")];
  const id = await h.submit();
  await h.run();
  assert.deepEqual([h.jobs.get(id).failureCode, h.model.requests.length], ["EXECUTION_FAILED", 1]);
});

for (const [action, status] of [["cancel", "cancelled"], ["skip", "skipped"]] as const) {
  test(`${action} stops the generation and the queue goes on`, async (t) => {
    const h = setup(t);
    h.model.steps = ["hang"];
    const id = await h.submit();
    const next = await h.submit();
    await h.run();
    assert.equal(h.jobs.get(id).status, "running");
    h.jobs[action](id);
    h.worker.abort(id);
    await h.settle();
    assert.equal(h.model.aborted, 1);
    assert.deepEqual([h.jobs.get(id).status, h.jobs.get(next).status], [status, "completed"]);
    assert.throws(() => h.jobs.cancel(id), refused("INVALID_TRANSITION"));
  });
}

test("an answer that arrives after the cancellation is ignored", async (t) => {
  const h = setup(t);
  const id = await h.submit();
  await h.monitor.check();
  h.jobs.claimNext();
  h.jobs.cancel(id);
  h.jobs.complete(id, { task: "summarize_context", output: { summary: "s", key_facts: ["f"], files: [] } }, false);
  h.jobs.fail(id, "TIMEOUT", "late");
  assert.deepEqual([...states(h.jobs.get(id)), h.jobs.get(id).result], ["cancelled", null, null]);
});

test("only a context summary can be skipped", async (t) => {
  const h = setup(t);
  const id = await h.submit({ task: "classify" });
  assert.throws(() => h.jobs.skip(id), refused("VALIDATION"));
});

test("an override before or after queueing waits for Claude and keeps the history", async (t) => {
  const h = setup(t);
  const id = await h.submit({ provider: "claude_code" });
  await h.run();
  assert.deepEqual(states(h.jobs.get(id)), ["awaiting_claude", "pending"]);
  assert.equal(h.model.requests.length, 0);
  h.jobs.reroute(id, "ollama");
  h.worker.wake();
  await h.settle();
  assert.deepEqual(states(h.jobs.get(id)), ["completed", "dismissed"]);

  h.model.steps = ["hang"];
  const running = await h.submit();
  await h.run();
  h.jobs.reroute(running, "claude_code");
  h.worker.abort(running);
  await h.settle();
  assert.deepEqual(states(h.jobs.get(running)), ["awaiting_claude", "pending"]);
  assert.deepEqual(h.jobs.get(running).routingHistory.map((d) => [d.provider, d.decidedBy]), [["ollama", "rule"], ["claude_code", "user"]]);
  h.jobs.dismissEscalation(running);
  assert.deepEqual(states(h.jobs.get(running)), ["cancelled", "dismissed"]);
});

test("jobs wait while Ollama is gone and fail after three interruptions", async (t) => {
  const h = setup(t);
  const lost = new LocalModelError("unavailable", "ECONNRESET");
  h.model.reachable = false;
  const id = await h.submit();
  await h.run();
  assert.deepEqual([h.jobs.get(id).status, h.monitor.status.status, h.monitor.status.usable], ["queued", "disconnected", false]);
  h.model.reachable = true;
  h.model.steps = [lost, good];
  await h.run();
  assert.deepEqual([h.jobs.get(id).status, h.monitor.status.usable], ["queued", false], "waits for the next check");
  await h.run();
  assert.equal(h.jobs.get(id).status, "completed");

  h.model.steps = [lost, lost, lost];
  const broken = await h.submit();
  for (let i = 0; i < 3; i++) await h.run();
  assert.deepEqual([h.jobs.get(broken).status, h.jobs.get(broken).failureCode], ["failed", "PROVIDER_UNAVAILABLE"]);
});

test("a missing model is reported and never used", async (t) => {
  const h = setup(t);
  h.model.models = ["other"];
  const id = await h.submit();
  await h.run();
  assert.deepEqual([h.monitor.status.status, h.monitor.status.reason, h.jobs.get(id).status], ["degraded", "model_missing", "queued"]);
  await h.run();
  assert.equal(h.statuses.length, 1, "an unchanged state is not announced again");
  assert.equal(h.db.get("SELECT count(*) AS n FROM events WHERE event_type LIKE 'agent.%'")!["n"], 1);
});

test("a restart returns the running job to the queue; a job that keeps crashing the runtime fails", async (t) => {
  const s = store(t);
  let h = setup(t, s);
  const id = await h.submit();
  h.model.steps = ["hang"];
  await h.run();
  h.worker.stop(); // orderly shutdown
  assert.equal(h.jobs.get(id).status, "queued");
  for (let i = 0; i < 3; i++) {
    h = setup(t, s);
    h.jobs.claimNext(); // and the runtime dies here
    h = setup(t, s);
    h.jobs.recoverInterrupted();
  }
  assert.deepEqual([h.jobs.get(id).status, h.jobs.get(id).failureCode], ["failed", "INTERRUPTED"]);
});

test("the database refuses a second running job and a result without completion", async (t) => {
  const h = setup(t);
  const [a, b] = [await h.submit(), await h.submit()];
  h.jobs.claimNext();
  assert.throws(() => h.db.run("UPDATE ollama_jobs SET status = 'running' WHERE id = ?", b), /UNIQUE/);
  assert.throws(() => h.db.run("UPDATE ollama_jobs SET status = 'completed' WHERE id = ?", a), /CHECK/);
});

test("summarize_run asks git only for a connected repository", async (t) => {
  const h = setup(t);
  await assert.rejects(h.submit({ task: "summarize_run", repositoryId: "nope" }), refused("NOT_FOUND"));
  const id = await h.submit({ task: "summarize_run" });
  assert.equal(h.jobs.get(id).facts.changedFiles, null);
});

test("after 30 days only numbers and decisions stay", async (t) => {
  const h = setup(t);
  const day = 86_400_000;
  const source = { kind: "text" as const, text: "SECRET-TITLE\nERROR SECRET-LINE\n" + "x".repeat(4_000) };
  h.model.steps = [JSON.stringify({ summary: "SECRET-RESULT", key_facts: ["f"], files: [] }), "{", "{"];
  const done = await h.submit({ source });
  const failed = await h.submit({ source });
  await h.run();
  const waiting = await h.submit({ source, provider: "claude_code" });
  const before = h.jobs.get(done);

  h.clock.time += 30 * day;
  assert.equal(h.jobs.purgeExpired(), 0, "exactly 30 days is not yet over");
  h.clock.time += 1;
  const recent = await h.submit();
  assert.equal(h.jobs.purgeExpired(), 3);
  assert.equal(h.jobs.purgeExpired(), 0);

  const after = h.jobs.get(done);
  assert.deepEqual([after.title, after.result, after.facts.problems], ["", null, []]);
  for (const key of ["id", "task", "status", "inputChars", "queuedAt", "startedAt", "finishedAt", "usage", "routingHistory", "model"] as const) {
    assert.deepEqual(after[key], before[key], key);
  }
  assert.deepEqual(states(h.jobs.get(waiting)), ["cancelled", "dismissed"]);
  assert.deepEqual(states(h.jobs.get(failed)), ["failed", "dismissed"]);
  assert.throws(() => h.jobs.retry(failed), refused("VALIDATION"));
  assert.throws(() => h.jobs.reroute(failed, "claude_code"), refused("VALIDATION"));
  assert.equal(h.jobs.get(recent).facts.problems.length, 1);
  assert.equal(h.events().filter((e) => e === "helper.content_purged").length, 3);

  h.db.truncateLog();
  for (const file of [h.s.dbPath, `${h.s.dbPath}-wal`]) {
    assert.equal(existsSync(file) && readFileSync(file).includes("SECRET"), false, `${file} still contains the text`);
  }
});

test("a running job keeps its content until it ends", async (t) => {
  const h = setup(t);
  const id = await h.submit();
  h.jobs.claimNext();
  h.clock.time += 40 * 86_400_000;
  assert.equal(h.jobs.purgeExpired(), 0);
  h.jobs.fail(id, "TIMEOUT", "x");
  assert.equal(h.jobs.purgeExpired(), 1);
});

test("a deleted job is gone for good: its text, its place in the list", async (t) => {
  const h = setup(t);
  const id = await h.submit({ source: { kind: "text", text: "SECRET-TITLE\nERROR SECRET-LINE" }, provider: "claude_code" });
  h.jobs.delete(id);
  assert.throws(() => h.jobs.get(id), refused("NOT_FOUND"));
  assert.deepEqual(h.jobs.list(), []);
  assert.equal(h.jobs.purgeExpired(), 0);
  h.db.truncateLog();
  for (const file of [h.s.dbPath, `${h.s.dbPath}-wal`]) {
    assert.equal(existsSync(file) && readFileSync(file).includes("SECRET"), false, `${file} still contains the text`);
  }

  const running = await h.submit();
  h.jobs.claimNext();
  assert.throws(() => h.jobs.delete(running), refused("INVALID_TRANSITION"));
});
