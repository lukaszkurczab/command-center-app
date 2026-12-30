import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { eventRegistry } from "@command-center/contracts";
import { type BridgeEvent, type CalendarBridge, Planner } from "@command-center/core";
import { SqliteUnitOfWork } from "../src/index.ts";
import { ids, store, testClock } from "./helpers.ts";

const at = (hour: number) => Date.parse(`2026-12-21T00:00:00Z`) + hour * 3_600_000;
const event = (id: string, from: number, to: number, more: Partial<BridgeEvent> = {}): BridgeEvent =>
  ({ id, calendarId: "c", title: id, startAt: at(from), endAt: at(to), startDate: null, endDate: null, repeats: false, blockId: null, ...more });

/** A calendar in memory, standing in for the one of macOS. */
function fake() {
  const events = new Map<string, BridgeEvent>();
  const alarms: boolean[] = [];
  let access: "granted" | "notDetermined" = "notDetermined";
  let next = 0;
  const bridge: CalendarBridge = {
    access: async () => access,
    request: async () => (access = "granted"),
    calendars: async () => [{ id: "c", title: "Ja", account: "iCloud", writable: true, exchange: false }, { id: "h", title: "Święta", account: "Inne", writable: false, exchange: false }],
    events: async (ids) => [...events.values()].filter((e) => ids.includes(e.calendarId)),
    get: async (id) => events.get(id) ?? null,
    save: async (input) => {
      const saved = event(input.id ?? `e${++next}`, 0, 0, { calendarId: input.calendarId, title: input.title, startAt: input.startAt, endAt: input.endAt, blockId: input.blockId });
      events.set(saved.id, saved);
      alarms.push(input.alarm);
      return saved;
    },
    remove: async (id) => void events.delete(id),
  };
  return { bridge, events, alarms };
}

function setup(t: TestContext) {
  const uow = new SqliteUnitOfWork(store(t).ready().db, eventRegistry);
  const calendar = fake();
  const clock = testClock(at(0));
  return { calendar, clock, planner: new Planner({ uow, clock, ids }, calendar.bridge) };
}

test("nothing is read before the owner allows it; then chosen calendars are read, holidays left out", async (t) => {
  const { calendar, planner } = setup(t);
  calendar.events.set("a", event("a", 9, 10, { repeats: true }));
  calendar.events.set("h", event("święto", 0, 24, { calendarId: "h" }));
  assert.equal(planner.state().access, "unknown", "not asked yet is not the same as not allowed");
  await planner.sync();
  assert.deepEqual([planner.state().access, planner.range(at(0), at(24)).events.length], ["notDetermined", 0]);
  await planner.connect();
  assert.deepEqual(planner.range(at(0), at(24)).events.map((e) => e.title), ["a"]);
  assert.deepEqual(planner.state().calendars.map((c) => [c.id, c.selected]).sort(), [["c", true], ["h", false]]);
});

test("a block written to the calendar is shown once, and a change made there is never overwritten silently", async (t) => {
  const { calendar, planner } = setup(t);
  await planner.connect();
  const block = await planner.saveBlock({ title: "Siłownia", category: "private", startAt: at(17), endAt: at(18), tz: "Europe/Warsaw" });
  assert.equal(calendar.events.size, 0, "nothing goes to the calendar without a click");
  const id = (await planner.publish(block.id, "c")).published!.eventId;
  await planner.sync();
  assert.deepEqual([planner.range(at(0), at(24)).blocks.length, planner.range(at(0), at(24)).events.length], [1, 0]);

  calendar.events.set(id, { ...calendar.events.get(id)!, title: "Siłownia z Tomkiem" });
  const moved = await planner.saveBlock({ id: block.id, title: "Siłownia", category: "private", startAt: at(16), endAt: at(17), tz: "Europe/Warsaw" });
  assert.equal(moved.conflict!.title, "Siłownia z Tomkiem");
  assert.equal(calendar.events.get(id)!.title, "Siłownia z Tomkiem");
  await assert.rejects(planner.deleteBlock(block.id), { code: "CONFLICT" });

  assert.equal((await planner.resolve(block.id, "local")).conflict, null);
  assert.equal(calendar.events.get(id)!.title, "Siłownia");
  calendar.events.delete(id);
  await planner.sync();
  assert.equal(planner.range(at(0), at(24)).blocks[0]!.conflict!.deleted, true);
  await planner.deleteBlock(block.id);
  assert.equal(planner.range(at(0), at(24)).blocks.length, 0);
});

test("a reminder is told once, also after its time was missed, and stays until it is ticked off", async (t) => {
  const { calendar, clock, planner } = setup(t);
  await planner.connect();
  const told: string[] = [];
  let sent = true;
  const check = () => planner.announce((title) => { if (sent) told.push(title); return sent; });
  const input = { title: "Odnowić klucz", category: "work" as const, startAt: at(9), endAt: at(9.25), tz: "Europe/Warsaw" };
  await planner.saveBlock({ ...input, title: "Zwykły blok" });
  const { id } = await planner.saveBlock({ ...input, reminder: true });
  check();
  assert.deepEqual(told, [], "not before its time");
  clock.time = at(40);
  sent = false;
  check();
  sent = true;
  check();
  check();
  assert.deepEqual(told, ["Odnowić klucz"], "tried again until it was sent, then never again");
  assert.deepEqual(planner.reminders().map((r) => r.id), [id]);

  await planner.saveBlock({ ...input, id, title: "Odnowić klucz SMTP" });
  check();
  assert.equal(told.length, 1, "a new name is not a new reminder");
  await planner.saveBlock({ ...input, id, startAt: at(41), endAt: at(41.25) });
  clock.time = at(42);
  check();
  assert.equal(told.length, 2, "moved to another time, it tells again");

  await planner.publish(id, "c");
  assert.deepEqual(calendar.alarms, [true]);
  await planner.sync();
  assert.equal(planner.setReminderDone(id, true).reminder!.doneAt, at(42));
  assert.equal(planner.reminders().length, 0);
  planner.setReminderDone(id, false);
  check();
  assert.deepEqual([planner.reminders().length, told.length], [1, 2]);
});
