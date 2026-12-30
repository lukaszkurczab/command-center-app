import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PastedImages } from "../src/claude/pasted.ts";
import { createPolicy } from "../src/claude/policy.ts";
import { tempDir } from "./helpers.ts";

test("a pasted picture can be read by the run but not changed, and goes with its message or its age", (t) => {
  const pasted = new PastedImages(join(tempDir(t), "pasted"));
  const [first, second] = [pasted.save(Buffer.from("a"), "png"), pasted.save(Buffer.from("b"), "jpeg")];
  assert.equal(readFileSync(first, "utf8"), "a");

  const policy = createPolicy(tempDir(t), "careful", undefined, undefined, false, new Map(), [pasted.folder]);
  assert.equal(policy({ toolName: "Read", input: { file_path: first } }).decision, "allow");
  assert.equal(policy({ toolName: "Write", input: { file_path: first, content: "" } }).decision, "deny");

  pasted.removeNamedIn(`Popraw to\n\nZrzut ekranu: ${first}`);
  assert.deepEqual([existsSync(first), existsSync(second)], [false, true]);
  pasted.prune(0);
  assert.ok(existsSync(second));
  pasted.prune(Date.now() + 60_000);
  assert.equal(existsSync(second), false);
});
