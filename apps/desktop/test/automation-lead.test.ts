import assert from "node:assert/strict";
import { test } from "node:test";
import type { Automation } from "@command-center/contracts";
import { byHour, leadTask, repeatText, weekStates, whenText } from "../src/automation-lead.ts";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const task = (id: string, extra: Partial<Automation> = {}): Automation => ({
  id, description: "", prompt: "x", changedAt: "", nextAt: null, lastAt: null, failure: null,
  schedule: { enabled: true, time: "08:00", repeat: "daily", days: [], repositoryId: "r" }, ...extra,
});

test("a failed start leads, then what starts next; with nothing to start there is no lead", () => {
  const soon = task("soon", { nextAt: at(24, 8).toISOString() }), later = task("later", { nextAt: at(25, 8).toISOString() });
  assert.equal(leadTask([later, soon])?.id, "soon");
  assert.equal(leadTask([soon, { ...later, failure: "no repository" }])?.id, "later");
  assert.equal(leadTask([task("off")]), null);
  assert.equal(leadTask([]), null);
});

test("a day is marked as started or failed only when the host's answer proves it", () => {
  const now = at(24, 12).getTime(); // Thursday
  const days = [23, 24, 25, 26].map((d) => at(d, 0)), soonest = at(25, 8).getTime();
  const daily = task("a", { lastAt: at(24, 8, 1).toISOString() });
  assert.deepEqual(weekStates(daily, days, now, soonest), ["past", "done", "next", "due"]);
  assert.deepEqual(weekStates(daily, days, now, soonest - 1), ["past", "done", "due", "due"], "only the first start of all the tasks stands out");
  assert.deepEqual(weekStates({ ...daily, lastAt: at(23, 8, 1).toISOString(), failure: "x" }, days, now, soonest), ["done", "failed", "next", "due"]);
  const madeUp = task("b", { lastAt: at(24, 9).toISOString(), schedule: { ...daily.schedule!, time: "18:00" } });
  assert.equal(weekStates(madeUp, days, now, soonest)[1], "due", "yesterday's run made up this morning is not today's run");
  assert.equal(weekStates(task("c", { schedule: { ...daily.schedule!, enabled: false } }), days, now, soonest)[2], "off");
  assert.equal(weekStates(task("d", { schedule: null }), days, now, soonest)[2], null);
});

test("tasks go by their hour, the switched off and the never scheduled last", () => {
  const with_ = (id: string, time: string, enabled = true) => task(id, { schedule: { ...task("x").schedule!, time, enabled } });
  assert.deepEqual(byHour([task("none", { schedule: null }), with_("off", "05:00", false), with_("late", "18:00"), with_("early", "06:30")]).map((t) => t.id), ["early", "late", "off", "none"]);
});

test("times are told the way the owner says them", () => {
  const now = at(24, 22).getTime();
  assert.equal(whenText(at(25, 6, 30).toISOString(), now), "jutro o 06:30");
  assert.equal(whenText(at(29, 8).toISOString(), now), "we wtorek o 08:00");
  assert.equal(whenText(at(31, 8).toISOString(), now), "31 grudnia o 08:00");
  assert.equal(whenText(at(23, 8).toISOString(), now), "wczoraj o 08:00");
  assert.equal(repeatText({ ...task("x").schedule!, repeat: "week", days: [1, 2, 3, 4, 5] }), "Pn–Pt");
});
