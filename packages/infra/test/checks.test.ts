import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { questionOf, reportOf } from "@command-center/contracts";
import { findElement } from "../src/claude/screen.ts";
import { checkCommand, type ChildProcesses, runCheck, type SpawnOptions } from "../src/index.ts";
import { tempDir } from "./helpers.ts";

test("only a check or test script is run, with the repository's package manager", (t) => {
  const folder = tempDir(t);
  assert.equal(checkCommand(folder), null);
  writeFileSync(join(folder, "package.json"), JSON.stringify({ scripts: { test: "x", lint: "y" } }));
  writeFileSync(join(folder, "pnpm-lock.yaml"), "");
  assert.equal(checkCommand(folder), "pnpm run test");
});

test("tests that hang are stopped and say so, and the owner can stop them", async (t) => {
  const children = { spawn: async ({ command, args, onStarted }: SpawnOptions) => { const child = spawn(command, args, { detached: true }); onStarted?.(child); return child; } } as unknown as ChildProcesses;
  const folder = tempDir(t);
  const late = await runCheck(children, folder, "sleep 60", { timeoutMs: 200 });
  assert.equal(late?.ok, false);
  assert.match(late!.tail, /^Przerwane: nie skończyło się/);
  assert.deepEqual(await runCheck(children, folder, "sleep 60", { signal: AbortSignal.timeout(200) }), { command: "sleep 60", ok: false, tail: "" });
});

test("the commit subject and what was not checked come from the agent's last answer", () => {
  const messages = [{ kind: "assistant", text: "Commit: old" }, { kind: "assistant", text: "Gotowe.\n\n**Commit:** Fix one value per dimension\nNiesprawdzone: symulator" }];
  assert.deepEqual(reportOf(messages), { commit: "Fix one value per dimension", unchecked: "symulator", state: null });
  assert.equal(reportOf([{ kind: "assistant", text: "Gotowe.\n\n**Niesprawdzone:**\n- symulator\n- wydruk\n\nStan: gotowe" }]).unchecked, "- symulator\n- wydruk");
  assert.deepEqual(reportOf([]), { commit: null, unchecked: null, state: null });
});

test("tapping by text picks the smallest element with that label, an exact one first", () => {
  const at = (AXLabel: string, width: number, x = 0) => ({ AXLabel, frame: { x, y: 0, width, height: 10 } });
  const screen = [at("Settings, General, Camera", 400), at("General information", 100), at("General", 200, 40), at("Hidden", 0)];
  assert.deepEqual(findElement(screen, "general"), { x: 140, y: 5 });
  assert.deepEqual(findElement(screen, "info"), { x: 50, y: 5 });
  assert.equal(findElement(screen, "Hidden"), null);
});

test("a question to the owner is told from finished work", () => {
  assert.equal(questionOf("Mam dwie drogi.\n\nPytanie: Którą paczkę wziąć najpierw?", false), "Którą paczkę wziąć najpierw?");
  assert.equal(questionOf("Zrobione.\nStan: decyzja — wybór progu\nCommit: Add x\nNiesprawdzone: nic", false), "wybór progu");
  // A bare question ends the turn only when nothing was changed; after work it is often an offer.
  assert.equal(questionOf("Nie wiem, od której gałęzi zacząć. Od master czy od quality/az104-sla?", true), "Nie wiem, od której gałęzi zacząć. Od master czy od quality/az104-sla?");
  assert.equal(questionOf("Poprawione.\nChcesz też testy?\nCommit: Fix y\nNiesprawdzone: nic", false), null);
  assert.equal(questionOf("Gotowe, wszystko przeszło.", true), null);
});
