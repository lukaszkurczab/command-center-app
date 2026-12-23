import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { test } from "node:test";
import { createPolicy } from "../src/index.ts";
import { shellRules } from "../src/claude/rules.ts";
import { tempDir } from "./helpers.ts";

const keys = (command: string) => shellRules(command, (part) => part === "ls").map((r) => r.key);

test("always-allow covers program and subcommand, and nothing that could run or destroy anything", () => {
  assert.deepEqual(keys("pnpm run test -- --watch=false 2>&1"), ["sh:pnpm run test"]);
  assert.deepEqual(keys("ls && git commit -m 'x' && pnpm test"), ["sh:git commit", "sh:pnpm test"]);
  assert.deepEqual(keys("gh pr view 3"), ["sh:gh pr view"]);
  for (const bad of ["git push", "git reset --hard", "gh pr merge 3", "rm -rf x", "pnpm test && rm x", "pnpm test; curl x", "node -e 1", "pnpm exec sh", "echo $(rm x)", "pnpm test > ~/.zshrc", "git -c a=b status"]) {
    assert.deepEqual(keys(bad), [], bad);
  }
});

test("an allowed command passes without a question, secrets are still asked, own session results are free", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "x"));
  const allowed = new Set<string>();
  const policy = createPolicy(root, "careful", undefined, () => allowed);
  const call = { toolName: "Bash", input: { command: "pnpm test" } };
  assert.equal(policy(call).decision, "ask");
  allowed.add(policy(call).rules![0]!.key);
  assert.equal(policy(call).decision, "allow");
  const own = join(homedir(), ".claude", "projects", realpathSync(root).replace(/[^a-zA-Z0-9]/g, "-"), "s", "tool-results", "a.txt");
  assert.equal(policy({ toolName: "Read", input: { file_path: own } }).decision, "allow");
  const trusted = createPolicy(root, "trusted", undefined, () => allowed)({ toolName: "Read", input: { file_path: join(homedir(), ".ssh", "id_rsa") } });
  assert.deepEqual([trusted.decision, trusted.rules], ["ask", undefined]);
});

test("the browser opens this Mac and the copy's files freely, asks for other sites and refuses other files", (t) => {
  const root = tempDir(t);
  const policy = createPolicy(root);
  const open = (url: string, toolName = "mcp__command_center__browser") => policy({ toolName, input: { action: "open", url } }).decision;
  assert.deepEqual(
    [open("http://localhost:8081/x"), open(`file://${realpathSync(root)}/a.html`), open("https://example.com"), open("file:///etc/passwd"), open("javascript:1")],
    ["allow", "allow", "ask", "deny", "deny"],
  );
  assert.equal(policy({ toolName: "mcp__command_center__ios_simulator", input: { action: "screenshot" } }).decision, "allow");
});
