// The client against answers recorded from a real Ollama. No model is needed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type HelperTask, helperTasks, modelOutputJsonSchema } from "@command-center/contracts";
import { buildPrompt, type ChatRequest, estimateLocalTokens, extractFacts, LocalModelError, modelOptions, parseModelOutput } from "@command-center/core";
import { OllamaClient } from "@command-center/infra";
import { fakeOllama, fixtures } from "../support/fake-ollama.ts";
import { waitFor } from "../support/processes.ts";
import { data } from "../support/s4-samples.ts";

const request = (task: HelperTask): ChatRequest => ({
  model: "qwen3.5:9b", messages: [{ role: "user", content: "x" }], format: modelOutputJsonSchema(task), think: modelOptions.think,
  options: { num_ctx: modelOptions.num_ctx, num_predict: modelOptions.num_predict, temperature: modelOptions.temperature, seed: 1 },
});
const never = new AbortController().signal;
const kind = (expected: LocalModelError["kind"], message?: RegExp) => (error: unknown) =>
  error instanceof LocalModelError && error.kind === expected && (message?.test(error.message) ?? true);

test("reads version, models and model details", async (t) => {
  const client = new OllamaClient((await fakeOllama(t)).port);
  assert.equal(await client.version(), client.testedVersion, "fixtures belong to the tested version");
  assert.deepEqual(await client.listModels(), ["qwen3.5:9b"]);
  assert.deepEqual(await client.loadedModels(), ["qwen3.5:9b"]);
  const info = await client.describe("qwen3.5:9b");
  assert.equal(info.contextWindow, 262_144);
  assert.ok(info.capabilities.includes("completion"));
});

for (const task of helperTasks) {
  test(`${task}: the recorded answer passes the schema`, async (t) => {
    const ollama = await fakeOllama(t);
    const answer = await new OllamaClient(ollama.port).chat(request(task), never);
    const parsed = parseModelOutput(task, answer.content, answer.doneReason);
    assert.ok(parsed.ok, JSON.stringify(parsed));
    assert.ok(answer.usage.inputTokens > 0 && answer.usage.outputTokens > 0 && answer.usage.durationMs > 0);
    const [sent] = ollama.requests;
    assert.deepEqual([sent.stream, sent.think, sent.options.num_ctx, sent.options.temperature], [false, false, 16_384, 0.2]);
    assert.deepEqual(sent.format, modelOutputJsonSchema(task));
  });
}

test("the token estimate is not below the counts measured by Ollama", () => {
  for (const [task, id] of [["summarize_context", "ctx-06"], ["classify", "cls-02"], ["summarize_run", "run-02"]] as const) {
    const input = data[task].find((e) => e.id === id)!.input;
    const { messages } = buildPrompt(task, input, { ...extractFacts(input), changedFiles: null, omittedChangedFiles: 0 });
    const estimate = messages.reduce((sum, m) => sum + estimateLocalTokens(m.content), 0);
    const measured = (fixtures[task].body as { prompt_eval_count: number }).prompt_eval_count;
    assert.ok(estimate >= measured - 20, `${id}: estimated ${estimate}, measured ${measured}`); // 20 = chat template, has its own reserve
  }
});

test("a cut-off answer is recognised", async (t) => {
  const ollama = await fakeOllama(t);
  ollama.chat = ["cutOff"];
  const answer = await new OllamaClient(ollama.port).chat(request("summarize_run"), never);
  assert.equal(answer.doneReason, "length");
  assert.equal(parseModelOutput("summarize_run", answer.content, answer.doneReason).ok, false);
});

test("tells a missing service or model from a refused request", async (t) => {
  const ollama = await fakeOllama(t);
  const client = new OllamaClient(ollama.port);
  ollama.chat = ["chatMissing", "chatInvalidRequest", "reset", { status: 200, body: "<html>" }, { status: 200, body: { done: true } }];
  assert.equal(fixtures.chatMissing.status, 404);
  await assert.rejects(client.chat(request("classify"), never), kind("unavailable", /not found/));
  await assert.rejects(client.chat(request("classify"), never), kind("failed", /HTTP 400/));
  await assert.rejects(client.chat(request("classify"), never), kind("unavailable"));
  await assert.rejects(client.chat(request("classify"), never), kind("failed", /without JSON/));
  await assert.rejects(client.chat(request("classify"), never), kind("failed", /unexpected response/));
  await ollama.stop();
  await assert.rejects(client.version(), kind("unavailable", /ECONNREFUSED/));
});

test("abort closes the connection, which stops the generation", async (t) => {
  const ollama = await fakeOllama(t);
  ollama.chat = ["hang"];
  const abort = new AbortController();
  const pending = new OllamaClient(ollama.port).chat(request("classify"), abort.signal);
  await waitFor("request", () => ollama.requests.length === 1);
  abort.abort();
  await assert.rejects(pending, LocalModelError);
  await waitFor("closed connection", () => ollama.aborted === 1);
});
