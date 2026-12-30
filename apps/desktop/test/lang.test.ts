import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { setLanguage } from "@command-center/contracts";
import ts from "typescript";
import { formatAgo, processesText } from "../src/texts.ts";

after(() => setLanguage("pl"));

const root = fileURLToPath(new URL("../../../", import.meta.url));
const files = globSync(["packages/*/src/**/*.ts", "apps/runtime/src/**/*.ts", "apps/desktop/src/**/*.{ts,tsx}", "apps/desktop/layout-audit/demo-core.ts"], { cwd: root });

/** Polish that is not interface: prompts for Claude, names and headings read from the vault, stored defaults, words for speech. */
const promptFiles = [
  "apps/desktop/src/comments.ts", "apps/desktop/src/flow.ts", "apps/desktop/src/speech-text.ts", "apps/desktop/src/task-prompt.ts",
  "packages/contracts/src/flows.ts", "packages/contracts/src/guidance.ts", "packages/contracts/src/workflow.ts",
  "packages/core/src/claude/classify.ts", "packages/core/src/claude/grants.ts", "packages/core/src/claude/prepare.ts", "packages/core/src/claude/review.ts",
  "packages/infra/src/learning/store.ts", "packages/infra/src/sqlite/schema.ts", "packages/infra/src/projects/candidates.ts", "packages/infra/src/projects/knowledge.ts", "packages/infra/src/projects/reader.ts",
];
const notInterface = /^(Następne zadanie|Zatwierdzam |Zadanie z mojej listy: |Pytanie: |\nOdpowiedź: |zdecyduj sam|Urządzenie$)|Poniżej końcówka logu|Wykonaj to zadanie\.|^Oceń moje rozwiązanie/;

function problems(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(`${root}${file}`, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const report = (node: ts.Node, what: string) => found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${what}`);
  const visit = (node: ts.Node, inFunction: boolean): void => {
    if (ts.isCallExpression(node) && node.expression.getText() === "tr") {
      if (node.arguments.length !== 2) report(node, "tr() needs both languages");
      // The runtime learns the language after its modules load, so a text made at load would stay Polish.
      if (!inFunction && !file.startsWith("apps/desktop/")) report(node, "tr() runs before the language is known");
      if (node.arguments[1]) visit(node.arguments[1], inFunction);
      return;
    }
    const text = ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node) ? node.text : "";
    if (/[ąćęłńóśźż„]/i.test(text) && !notInterface.test(text) && !promptFiles.includes(file)) report(node, `only in Polish: ${text.trim().slice(0, 80)}`);
    ts.forEachChild(node, (child) => visit(child, inFunction || ts.isFunctionLike(node)));
  };
  visit(source, false);
  return found;
}

test("every text of the app has an English version", () => {
  assert.ok(files.length > 100, "the source files were found");
  assert.deepEqual(files.flatMap(problems), []);
});

test("plurals and dates follow the language", () => {
  const counts = () => [1, 2, 5, 12, 22].map(processesText);
  const day = Date.UTC(2026, 11, 5, 12);
  assert.deepEqual(counts(), ["1 proces", "2 procesy", "5 procesów", "12 procesów", "22 procesy"]);
  assert.equal(formatAgo(day, day + 3 * 86_400_000), "5 gru");
  setLanguage("en");
  assert.deepEqual(counts(), ["1 process", "2 processes", "5 processes", "12 processes", "22 processes"]);
  assert.equal(formatAgo(day, day + 3 * 86_400_000), "5 Dec");
});
