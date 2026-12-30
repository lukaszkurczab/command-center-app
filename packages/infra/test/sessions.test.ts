import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { listClaudeSessions, readClaudeSession } from "../src/projects/sessions.ts";
import { tempDir } from "./helpers.ts";

const now = Date.now();
const lines = (...items: object[]) => items.map((i) => JSON.stringify(i)).join("\n") + "\n";
const user = (content: unknown, more = {}) => ({ type: "user", cwd: "/work/demo", message: { content }, ...more });
const claude = (...content: object[]) => ({ type: "assistant", message: { content } });

test("sessions outside the app are listed without its own runs, and only what people wrote is read", (t) => {
  const root = tempDir(t);
  for (const folder of ["-work-demo", "-home-app-worktrees-abc"]) mkdirSync(join(root, folder));
  writeFileSync(join(root, "-home-app-worktrees-abc", "own.jsonl"), lines(user("a run of the app")));
  writeFileSync(join(root, "-work-demo", "old.jsonl"), lines(user("long ago")));
  utimesSync(join(root, "-work-demo", "old.jsonl"), 1, 1);
  writeFileSync(join(root, "-work-demo", "one.jsonl"), lines(
    user("Fix the button<system-reminder>added by the program</system-reminder>"), user('<scheduled-task name="x">not typed</scheduled-task>'),
    user("not typed by a person", { isMeta: true }),
    claude({ type: "thinking", thinking: "hm" }), claude({ type: "tool_use", name: "Bash", input: {} }),
    user([{ type: "tool_result", content: "secret output" }]),
    claude({ type: "text", text: "Done." }),
    { type: "custom-title", customTitle: "Button" }, { type: "ai-title", aiTitle: "Fixing a button" },
  ) + '{"type":"assistant","mess');

  const [only, ...rest] = listClaudeSessions(root, "/home/app/worktrees", now);
  assert.deepEqual([only!.id, only!.title, only!.cwd, rest.length], ["-work-demo/one", "Button", "/work/demo", 0]);
  assert.deepEqual(readClaudeSession(root, only!.id), { messages: [{ role: "user", text: "Fix the button" }, { role: "assistant", text: "Done." }], earlier: false });
  assert.deepEqual(listClaudeSessions(join(root, "missing"), "/x", now), []);
  assert.throws(() => readClaudeSession(root, "../etc/passwd"), /not a name/);
  assert.throws(() => readClaudeSession(root, "-work-demo/none"), /no Claude session/);
});

test("of a long session only the last messages are read", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "-work-demo"));
  writeFileSync(join(root, "-work-demo", "long.jsonl"), lines(...Array.from({ length: 60 }, (_, i) => user(`message ${i}`))));
  const { messages, earlier } = readClaudeSession(root, "-work-demo/long");
  assert.deepEqual([messages.length, messages.at(-1)!.text, earlier], [40, "message 59", true]);
});
