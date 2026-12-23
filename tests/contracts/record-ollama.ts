// Records real answers of the local Ollama for the contract tests: `pnpm record:ollama`. Nothing is downloaded.
// After an Ollama upgrade run it, review the diff, and raise `testedVersion` in the client.
import { writeFileSync } from "node:fs";
import type { HelperTask } from "@command-center/contracts";
import { modelOutputJsonSchema } from "@command-center/contracts";
import { buildPrompt, extractFacts, modelOptions } from "@command-center/core";
import { data } from "../support/s4-samples.ts";
import type { Recorded } from "../support/fake-ollama.ts";

const model = "qwen3.5:9b";

async function call(method: "GET" | "POST", path: string, body?: object): Promise<Recorded> {
  const response = await fetch(`http://127.0.0.1:11434${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() };
}

function chat(task: HelperTask, id: string, options: object = {}): Promise<Recorded> {
  const input = data[task].find((e) => e.id === id)!.input;
  const { messages } = buildPrompt(task, input, { ...extractFacts(input), changedFiles: null, omittedChangedFiles: 0 });
  const { think, ...rest } = modelOptions;
  return call("POST", "/api/chat", {
    model, messages, think, format: modelOutputJsonSchema(task), options: { ...rest, seed: 1, ...options }, stream: false, keep_alive: "15m",
  });
}

const version = await call("GET", "/api/version");
const show = await call("POST", "/api/show", { model });
const { model_info, capabilities, details } = show.body as { model_info: Record<string, unknown>; capabilities: string[]; details: object };
const recorded: Record<string, Recorded> = {
  version,
  tags: await call("GET", "/api/tags"),
  // Licence, template and tokenizer tables are large and not read by the client.
  show: { status: show.status, body: { details, capabilities, model_info: Object.fromEntries(Object.entries(model_info).filter(([key]) => !key.startsWith("tokenizer."))) } },
  showMissing: await call("POST", "/api/show", { model: "nope:1b" }),
  chatMissing: await call("POST", "/api/chat", { model: "nope:1b", messages: [], stream: false }),
  chatInvalidRequest: await call("POST", "/api/chat", { model, messages: "text", stream: false }),
  summarize_context: await chat("summarize_context", "ctx-06"),
  classify: await chat("classify", "cls-02"),
  summarize_run: await chat("summarize_run", "run-02"),
  cutOff: await chat("summarize_run", "run-02", { num_predict: 20 }),
  ps: await call("GET", "/api/ps"),
};
const name = (version.body as { version: string }).version;
writeFileSync(new URL(`./fixtures/ollama-${name}.json`, import.meta.url), `${JSON.stringify(recorded, null, 2)}\n`);
console.log(`Recorded Ollama ${name}`);
