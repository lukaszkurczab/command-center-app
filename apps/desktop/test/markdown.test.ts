import assert from "node:assert/strict";
import { test } from "node:test";
import { inline, parseMarkdown } from "../src/markdown.ts";

test("what an agent writes becomes headings, lists and code instead of stars and backticks", () => {
  const blocks = parseMarkdown("## Plan\n\n**Kolejność:**\n1. Usunąć `work/x`.\n2. Drugi\n   dalszy ciąg\n\n- a\n- b\n```sh\ngit status\n```\n| A | B |\n|---|---|\n| 1 | 2 |");
  assert.deepEqual(blocks.map((b) => b.kind), ["heading", "paragraph", "list", "list", "code", "table"]);
  const [, strong, ordered] = blocks;
  assert.deepEqual(strong!.kind === "paragraph" && strong!.lines[0], [{ kind: "strong", text: "Kolejność:" }]);
  assert.equal(ordered!.kind === "list" && ordered!.ordered && ordered!.items.length, 2);
  assert.deepEqual(inline("Usunąć `a*b` i *to*, [link](https://x.y/(z)), 2 * 3 * 4"), [
    { kind: "text", text: "Usunąć " }, { kind: "code", text: "a*b" }, { kind: "text", text: " i " }, { kind: "em", text: "to" }, { kind: "text", text: ", link, 2 * 3 * 4" },
  ]);
});

test("markup stays text: nothing is turned into HTML", () => {
  assert.deepEqual(parseMarkdown("<img src=x onerror=alert(1)>"), [{ kind: "paragraph", lines: [[{ kind: "text", text: "<img src=x onerror=alert(1)>" }]] }]);
});
