import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { listAutomations, readSchedules, saveAutomation, saveSchedule, startDue } from "../src/projects/automations.ts";
import { tempDir } from "./helpers.ts";

test("scheduled tasks are read from their folders, and a new instruction keeps the header", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "morning-briefing"));
  mkdirSync(join(root, "empty"));
  writeFileSync(join(root, "morning-briefing", "SKILL.md"), "---\nname: morning-briefing\ndescription: Daily report\n---\n\nPrepare the report.\n");
  writeFileSync(join(root, ".DS_Store"), "");

  const [only, ...rest] = listAutomations(root);
  assert.deepEqual([only!.id, only!.description, only!.prompt, rest.length], ["morning-briefing", "Daily report", "Prepare the report.", 0]);
  assert.deepEqual(listAutomations(join(root, "missing")), []);

  saveAutomation(root, "morning-briefing", "  Prepare a shorter report.  ");
  assert.equal(readFileSync(join(root, "morning-briefing", "SKILL.md"), "utf8"), "---\nname: morning-briefing\ndescription: Daily report\n---\n\nPrepare a shorter report.\n");
  assert.throws(() => saveAutomation(root, "../outside", "x"), /not a name/);
  assert.throws(() => saveAutomation(root, "unknown", "x"), /no scheduled task/);
});

test("a scheduled task starts once when its time comes, also a time missed while the app was closed", async (t) => {
  const file = join(tempDir(t), "schedules.json");
  const at = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes).getTime(); // December 2026; the 21st is a Monday
  const tasks = [{ id: "report", description: "", prompt: "Write the report", changedAt: "" }];
  const started: string[] = [];
  const tick = (now: number) => startDue(file, tasks, now, async (task) => { started.push(task.prompt); });

  await tick(at(21, 9)); // nothing scheduled, no file
  saveSchedule(file, "report", { enabled: true, time: "08:00", repeat: "week", days: [1], repositoryId: "r1" }, at(21, 9));
  await tick(at(21, 9, 1)); // Monday 08:00 passed before the save
  await tick(at(27, 23)); // Sunday
  assert.deepEqual(started, []);
  await tick(at(29, 10)); // the app was closed on Monday the 28th
  await tick(at(29, 10, 1));
  assert.deepEqual(started, ["Write the report"]);
  assert.equal(readSchedules(file)["report"]?.startedAt, at(29, 10));

  saveSchedule(file, "report", { enabled: false, time: "08:00", repeat: "daily", days: [], repositoryId: "r1" }, at(29, 11));
  await tick(at(30, 9));
  assert.equal(started.length, 1, "switched off");

  saveSchedule(file, "report", { enabled: true, time: "06:30", repeat: "month", days: [1, 31], repositoryId: "r1" }, at(30, 9));
  await startDue(file, tasks, at(31, 6, 30), async () => { throw new Error("Claude is not connected"); });
  await tick(at(31, 6, 31));
  assert.equal(started.length, 1, "a failed start is not repeated");
  const kept = readSchedules(file)["report"];
  assert.equal(kept?.failure, "Claude is not connected");
  assert.equal(kept?.startedAt, at(29, 10));

  saveSchedule(file, "gone", { enabled: true, time: "00:00", repeat: "daily", days: [], repositoryId: "r1" }, at(30, 9));
  await tick(at(31, 7));
  assert.match(readSchedules(file)["gone"]?.failure ?? "", /no scheduled task/);
});
