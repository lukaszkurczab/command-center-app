// The whole Learn flow over RPC: published task, tests in their own process, help, grade, note and review date.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { dataDir, start } from "../support/runtime.ts";

test("from the next task to the saved attempt and its review date", async (t) => {
  const directory = dataDir(t);
  const vaults = join(directory, "vaults");
  execFileSync(process.execPath, [resolve("scripts/learning-install.ts")], { env: { ...process.env, COMMAND_CENTER_VAULTS: vaults, COMMAND_CENTER_DATA_DIR: directory }, stdio: "pipe" });
  const r = await start(t, directory, "runtime.ready", { COMMAND_CENTER_VAULTS: vaults });

  const view = await r.call("learning.next", {});
  assert.equal(view.task.id, "balanced-brackets");
  const other = await r.call("learning.next", { skip: [view.task.id] });
  assert.equal(other.task.id, "two-sum-budget", "the third task waits for this one");
  assert.ok(!JSON.stringify(other).includes("export function"), "no reference solution leaves the runtime");

  const loop = await r.call("learning.run", { id: "two-sum-budget", code: "function pickTwo(){for(;;){}}" });
  assert.equal(loop.outcome, "timeout");
  assert.equal((await r.call("learning.hint", { id: "two-sum-budget" })).hints.length, 1);
  const code = "function pickTwo(p, v){for(let i=0;i<p.length;i++)for(let j=i+1;j<p.length;j++)if(p[i]+p[j]===v)return [i,j]}";
  const done = await r.call("learning.finish", { id: "two-sum-budget", code, mistake: "", lesson: "mapa" });
  assert.deepEqual([done.grade, done.report.outcome], ["little_help", "passed"]);
  assert.ok(done.report.cases.filter((c: any) => c.hidden).every((c: any) => c.message === null));

  const attempts = join(vaults, "Knowledge", "Learning", "Algorithms-JS", "Attempts");
  const year = readdirSync(attempts)[0]!;
  assert.match(readFileSync(join(attempts, year, readdirSync(join(attempts, year))[0]!), "utf8"), /grade: little_help/);
  assert.equal((await r.call("learning.next", { skip: ["balanced-brackets"] })).task.id, "best-window", "its prerequisite is solved now");
});
