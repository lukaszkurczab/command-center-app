import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePatch, sideBySide } from "../src/diff-view.ts";

test("a patch is split into files with line numbers, and a replaced block stands side by side", () => {
  const patch = ["diff --git a/x/Zażółć.md b/x/Zażółć.md", "index 1..2 100644", "--- a/x/Zażółć.md", "+++ b/x/Zażółć.md", "@@ -3,3 +3,3 @@ head", " a", "-b", "-c", "+B", " d", "diff --git a/img.png b/img.png", "Binary files differ", ""].join("\n");
  const [text, image] = parsePatch(patch);
  assert.deepEqual([text!.path, image!.path, image!.hunks.length], ["x/Zażółć.md", "img.png", 0]);
  const rows = sideBySide(text!.hunks[0]!.lines).map(([a, b]) => [a?.old ?? null, a?.text ?? null, b?.new ?? null, b?.text ?? null]);
  assert.deepEqual(rows, [[3, "a", 3, "a"], [4, "b", 4, "B"], [5, "c", null, null], [6, "d", 5, "d"]]);
});
