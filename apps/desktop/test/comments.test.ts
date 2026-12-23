import assert from "node:assert/strict";
import { test } from "node:test";
import { commentsPrompt } from "../src/comments.ts";

test("every comment keeps its file, line and the line's text", () => {
  const prompt = commentsPrompt([
    { path: "a.ts", line: 3, old: false, text: "  const x = 1;", comment: "nazwij to " },
    { path: "b.ts", line: 9, old: true, text: "return;", comment: "przywróć" },
  ]);
  assert.match(prompt, /a\.ts:3\n  Wiersz: const x = 1;\n  Komentarz: nazwij to/);
  assert.match(prompt, /b\.ts:9 \(wiersz usunięty/);
});
