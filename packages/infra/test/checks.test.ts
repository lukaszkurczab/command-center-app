import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { reportOf } from "@command-center/contracts";
import { findElement } from "../src/claude/screen.ts";
import { checkCommand } from "../src/index.ts";
import { tempDir } from "./helpers.ts";

test("only a check or test script is run, with the repository's package manager", (t) => {
  const folder = tempDir(t);
  assert.equal(checkCommand(folder), null);
  writeFileSync(join(folder, "package.json"), JSON.stringify({ scripts: { test: "x", lint: "y" } }));
  writeFileSync(join(folder, "pnpm-lock.yaml"), "");
  assert.equal(checkCommand(folder), "pnpm run test");
});

test("the commit subject and what was not checked come from the agent's last answer", () => {
  const messages = [{ kind: "assistant", text: "Commit: old" }, { kind: "assistant", text: "Gotowe.\n\n**Commit:** Fix one value per dimension\nNiesprawdzone: symulator" }];
  assert.deepEqual(reportOf(messages), { commit: "Fix one value per dimension", unchecked: "symulator", state: null });
  assert.deepEqual(reportOf([]), { commit: null, unchecked: null, state: null });
});

test("tapping by text picks the smallest element with that label, an exact one first", () => {
  const at = (AXLabel: string, width: number, x = 0) => ({ AXLabel, frame: { x, y: 0, width, height: 10 } });
  const screen = [at("Settings, General, Camera", 400), at("General information", 100), at("General", 200, 40), at("Hidden", 0)];
  assert.deepEqual(findElement(screen, "general"), { x: 140, y: 5 });
  assert.deepEqual(findElement(screen, "info"), { x: 50, y: 5 });
  assert.equal(findElement(screen, "Hidden"), null);
});
