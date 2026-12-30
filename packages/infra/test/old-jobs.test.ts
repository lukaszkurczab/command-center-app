import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { OllamaClient } from "../src/index.ts";
import { memoryStore } from "./helpers.ts";

test("content of the removed local model's tasks is emptied once it is old, and only once", (t) => {
  const { db, uow } = memoryStore(t);
  const add = (id: string, status: "completed" | "cancelled", queuedAt: number) => db.run(
    `INSERT INTO ollama_jobs (id, task, title, input_text, input_chars, facts_json, status, result_json, attempts, interruptions, prompt_version, input_shortened, queued_at, version)
     VALUES (?, 'summarize_context', 'secret title', 'secret text', 11, '{}', ?, ?, 1, 0, 1, 0, ?, 1)`,
    id, status, status === "completed" ? '{"summary":"secret"}' : null, queuedAt,
  );
  add("done", "completed", 10);
  add("dropped", "cancelled", 10);
  add("recent", "completed", 100);
  const purge = () => uow.run((tx) => tx.oldJobs.purgeExpired(50, 200));
  assert.equal(purge(), 2);
  assert.equal(purge(), 0);
  const rows = db.all("SELECT id, title, input_text, result_json, content_purged_at FROM ollama_jobs ORDER BY id").map((r) => Object.values(r as object));
  assert.deepEqual(rows, [["done", "", "", "null", 200], ["dropped", "", "", null, 200], ["recent", "secret title", "secret text", '{"summary":"secret"}', null]]);
});

test("the search model answers with one vector a text, and a refusal says why", async (t) => {
  let answer: [number, unknown] = [200, { embeddings: [[1, 2]] }];
  const server = createServer((_, response) => { response.statusCode = answer[0]; response.end(JSON.stringify(answer[1])); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const client = new OllamaClient((server.address() as AddressInfo).port);
  assert.deepEqual(await client.embed("m", ["a"]), [[1, 2]]);
  await assert.rejects(client.embed("m", ["a", "b"]), /unexpected response/);
  answer = [404, { error: "model not found" }];
  await assert.rejects(client.embed("m", ["a"]), /HTTP 404 model not found/);
});
