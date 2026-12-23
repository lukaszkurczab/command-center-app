import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtractedFacts } from "@command-center/contracts";
import {
  buildPrompt, buildResult, estimateLocalTokens, extractFacts, modelOptions, override, parseModelOutput, route,
  shortenInput,
} from "../src/index.ts";

const facts = (text: string, changedFiles: ExtractedFacts["changedFiles"] = null): ExtractedFacts => ({
  ...extractFacts(text), changedFiles, omittedChangedFiles: 0,
});
const found = (text: string) => extractFacts(text).problems.map((p) => `${p.severity}:${p.line}`);

test("finds errors, warnings and security notices by code", () => {
  assert.deepEqual(found("ok\nsrc/a.ts(1,2): error TS2345: nope\nWARN  slow\nvulnerability GHSA-7x2p-11qq (high)\nBłąd: brak pliku"), [
    "error:2", "warning:3", "security:4", "error:5",
  ]);
  assert.deepEqual(found("0 errors, 0 warnings\n ✓ handles errors\nTests: 12 passed, no failures\nbez błędów"), []);
  assert.deepEqual(found("Tests: 3 failed, 0 errors"), ["error:1"]);
});

test("reads exit codes and reports repeated lines once", () => {
  const { problems, exitCodes } = extractFacts("ERROR timeout after 10 ms\nERROR timeout after 25 ms\nProcess exited with code 137\nexit 0");
  assert.equal(problems[0]!.count, 2);
  assert.ok(exitCodes.some((e) => e.code === 137 && e.line === 3));
});

test("limits the number and the length of stored problems", () => {
  const words = (i: number) => String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26));
  const { problems, omittedProblems } = extractFacts(Array.from({ length: 300 }, (_, i) => `ERROR ${words(i)} ${"x".repeat(900)}`).join("\n"));
  assert.equal(problems.length + omittedProblems, 300);
  assert.ok(problems.length < 300 && problems.every((p) => p.text.length <= 501));
});

test("a long input keeps its problems, start and end, and fits the context", () => {
  const lines = Array.from({ length: 20_000 }, (_, i) => `[${i}] Compiling module number ${i} of the application`);
  lines[0] = "FIRST LINE";
  lines[9_000] = "error TS2345: the planted problem";
  lines[19_999] = "LAST LINE";
  const input = lines.join("\n");
  const { messages, shortened } = buildPrompt("summarize_context", input, facts(input));
  const text = messages[1]!.content;
  assert.equal(shortened, true);
  for (const expected of ["FIRST LINE", "error TS2345", "[8999]", "[9001]", "LAST LINE", "lines omitted"]) assert.ok(text.includes(expected), expected);
  const total = messages.reduce((sum, m) => sum + estimateLocalTokens(m.content), 0);
  assert.ok(total + modelOptions.num_predict <= modelOptions.num_ctx, `${total} tokens`);
  assert.ok(total > modelOptions.num_ctx / 2, "the context is used");
});

test("shortening survives one enormous line and thousands of errors", () => {
  const huge = shortenInput("1;".repeat(400_000), [], 10_000);
  assert.ok(huge.shortened && estimateLocalTokens(huge.text) <= 10_000);
  const input = Array.from({ length: 5_000 }, (_, i) => `ERROR code ${String.fromCharCode(97 + (i % 26))}${i} failed`).join("\n");
  assert.ok(estimateLocalTokens(shortenInput(input, extractFacts(input).problems, 10_000).text) <= 10_000);
  assert.deepEqual(shortenInput("short", [], 100), { text: "short", shortened: false });
});

test("hostile input of the maximum size does not block the runtime", () => {
  const inputs = {
    word: "a".repeat(1_000_000), expected: "expected ".repeat(111_111), zeros: "0 ".repeat(500_000), spaces: " ".repeat(1_000_000),
    exit: "exit code ".repeat(100_000), hex: "0123456789abcdef ".repeat(58_000),
    errors: Array.from({ length: 50_000 }, (_, i) => `ERROR ${i.toString(26).replace(/\d/g, (d) => "qrstuvwxyz"[Number(d)]!)}`).join("\n"),
  };
  for (const [name, input] of Object.entries(inputs)) {
    // Processor time of this process, not the clock: a busy machine must not fail the test.
    const start = process.cpuUsage();
    buildPrompt("summarize_context", input, facts(input));
    const spent = process.cpuUsage(start);
    const ms = Math.round((spent.user + spent.system) / 1000);
    assert.ok(ms < 3_000, `${name}: ${ms} ms`);
  }
});

test("rejects every answer that does not fit the schema", () => {
  const good = { kind: "docs", complexity: "low", needs_claude: false, reason: "r" };
  const parse = (value: unknown, done = "stop") => parseModelOutput("classify", typeof value === "string" ? value : JSON.stringify(value), done).ok;
  assert.equal(parse(good), true);
  assert.equal(parse(good, "length"), false);
  for (const bad of ["not json", "", { ...good, kind: "other" }, { ...good, extra: 1 }, { ...good, reason: " " }, [good]]) assert.equal(parse(bad), false);
});

test("git decides which files changed, the model only describes them", () => {
  const output = { outcome: "success" as const, open_issues: [], changes: [{ file: "a.ts", what: "fix" }, { file: "invented.ts", what: "?" }] };
  const verified = buildResult("summarize_run", output, facts("x", [{ path: "src/a.ts", status: "modified" }, { path: "b.ts", status: "added" }]));
  assert.deepEqual(verified.task === "summarize_run" && [verified.changes, verified.changesVerified], [
    [{ path: "src/a.ts", status: "modified", what: "fix" }, { path: "b.ts", status: "added", what: null }], true,
  ]);
  const unverified = buildResult("summarize_run", output, facts("x"));
  assert.equal(unverified.task === "summarize_run" && unverified.changesVerified, false);
});

test("the router uses rules by task type and the owner can override them", () => {
  assert.deepEqual(route("classify", 5), { provider: "ollama", rule: "local_helper_task", decidedBy: "rule", createdAt: 5 });
  assert.deepEqual(override("claude_code", 6), { provider: "claude_code", rule: "owner_override", decidedBy: "user", createdAt: 6 });
});

