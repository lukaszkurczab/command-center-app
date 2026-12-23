// All 60 samples of spike S4 through the real queue, router and Ollama. Takes about 20 minutes: `pnpm test:live`.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { JobDetail } from "@command-center/contracts";
import { JobService, JobWorker } from "@command-center/core";
import { inputReader, OllamaClient } from "@command-center/infra";
import { ids, memoryStore } from "../../packages/infra/test/helpers.ts";
import { data, type Example } from "../support/s4-samples.ts";

const model = process.env["COMMAND_CENTER_LIVE_MODEL"] ?? "qwen3.5:9b";
const limit = Number(process.env["COMMAND_CENTER_LIVE_LIMIT"] ?? 20);
const client = new OllamaClient();
const installed = await client.listModels().then((models) => models.includes(model), () => false);

test("every S4 sample passes its schema", { skip: installed ? false : `Ollama with ${model} is not running` }, async (t) => {
  const { uow } = memoryStore(t);
  const services = { uow, clock: { now: () => Date.now() }, ids };
  const version = await client.version();
  uow.run((tx) => {
    const id = ids.next();
    tx.providers.save({ id, version: 1, status: "connected", detectedVersion: version, reason: null }, client.testedVersion, 1);
    tx.providers.saveModels(id, [{ name: model, contextWindow: null, capabilities: [] }], () => ids.next());
  });
  const jobs = new JobService(services, inputReader, { changedFiles: () => Promise.resolve({ files: [], omitted: 0 }) });
  const worker = new JobWorker({ jobs, model: client, modelName: () => model, isUsable: () => true, onProviderLost: () => {} });
  t.after(() => worker.stop());

  const samples = new Map<string, Example>();
  for (const task of ["summarize_context", "classify", "summarize_run"] as const) {
    for (const example of data[task].slice(0, limit)) {
      const job = await jobs.submit({ task, source: { kind: "text", text: example.input }, repositoryId: null });
      samples.set(job.id, example);
    }
  }
  const finished = new Promise<void>((resolve) => {
    jobs.onChange = () => jobs.list().every((j) => j.finishedAt !== null) && resolve();
  });
  worker.wake();
  await finished;

  const details = [...samples].map(([id, example]) => ({ example, job: jobs.get(id) }));
  for (const task of ["summarize_context", "classify", "summarize_run"] as const) {
    const rows = details.filter((d) => d.job.task === task);
    const seconds = rows.map((r) => (r.job.finishedAt! - r.job.startedAt!) / 1000).sort((a, b) => a - b);
    const planted = rows.flatMap((r) => r.example.must.map((must) => ({ id: r.example.id, must, kept: keeps(r.job, must) })));
    t.diagnostic(`${task}: ${rows.filter((r) => r.job.status === "completed").length}/${rows.length} valid, ` +
      `${rows.filter((r) => r.job.attempts > 1).length} needed a retry, median ${seconds[Math.floor(seconds.length / 2)]!.toFixed(1)} s, ` +
      `max ${seconds.at(-1)!.toFixed(1)} s, planted facts by the model ${planted.filter((p) => p.kept.model).length}/${planted.length}, ` +
      `with facts from code ${planted.filter((p) => p.kept.model || p.kept.code).length}/${planted.length}`);
    for (const p of planted) if (!p.kept.model && !p.kept.code) t.diagnostic(`missing in ${p.id}: ${p.must}`);
  }
  assert.deepEqual(details.filter((d) => d.job.status !== "completed").map((d) => [d.example.id, d.job.failureCode, d.job.failureMessage]), []);
});

/** `must` lists alternatives separated by "|". */
function keeps(job: JobDetail, must: string) {
  const has = (value: unknown) => must.split("|").some((part) => JSON.stringify(value).toLowerCase().includes(part.toLowerCase()));
  return { model: has(job.result), code: has(job.facts) };
}
