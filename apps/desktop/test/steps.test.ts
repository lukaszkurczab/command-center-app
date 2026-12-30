import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, toBlocks } from "../src/steps.ts";

const message = (position: number, kind: string, text: string, extra: object = {}) =>
  ({ position, turn: 1, kind, text, toolName: null, toolUseId: null, status: null, createdAt: position, ...extra }) as never;

test("a step is named by what it did, with the exact command kept for who wants it", () => {
  assert.deepEqual(describe("Bash", JSON.stringify({ command: "git status --short", description: "Check the tree" })), { title: "Check the tree", detail: "git status --short", kind: "run" });
  assert.deepEqual(["Read", "Edit", "Grep", "TodoWrite", null].map((tool) => describe(tool, "{}").kind), ["read", "edit", "search", "other", "other"]);
  assert.equal(describe("Read", JSON.stringify({ file_path: "/a/b/c.ts" })).title, "Czyta c.ts");
  assert.equal(describe("Grep", JSON.stringify({ pattern: "foo", path: "src" })).title, "Szuka „foo”");
  assert.equal(describe("TodoWrite", "{}").title, "TodoWrite");
  const cut = `{"command":"rg -n \\"foo bar\\" src","description":"Search for the cod`; // as stored: cut, not valid JSON
  assert.equal(describe("Bash", cut).detail, 'rg -n "foo bar" src');
});

test("a call and its result are one step, and steps between two messages are one group", () => {
  const blocks = toBlocks([
    message(1, "user", "do it"),
    message(2, "tool_call", "{}", { toolName: "Bash", toolUseId: "a" }),
    message(3, "tool_result", "ok", { toolUseId: "a", status: "ok" }),
    message(4, "tool_call", "{}", { toolName: "Bash", toolUseId: "b" }),
    message(5, "tool_result", "boom", { toolUseId: "b", status: "error" }),
    message(6, "assistant", "done"),
    message(7, "tool_result", "not allowed", { toolName: "Write", status: "denied" }),
    message(8, "tool_call", "{}", { toolName: "Bash", toolUseId: "c" }),
  ]);
  assert.deepEqual(blocks.map((b) => b.kind), ["say", "steps", "say", "steps"]);
  const [first, second] = blocks.filter((b) => b.kind === "steps");
  assert.deepEqual(first!.steps.map((s) => [s.status, s.output]), [["ok", "ok"], ["error", "boom"]]);
  assert.deepEqual(second!.steps.map((s) => s.status), ["denied", "pending"]);
});

test("project names are shown as words", async () => {
  const { projectLabel } = await import("../src/texts.ts");
  assert.deepEqual(["command-center", "CommandCenter", "fiszki", "Bez projektu"].map(projectLabel), ["Command Center", "Command Center", "Fiszki", "Bez projektu"]);
});
