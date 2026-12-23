import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { eventRegistry } from "@command-center/contracts";
import { type BridgeEvent, type CalendarBridge, freeWindows, Planner, suggestBlocks } from "@command-center/core";
import { SqliteUnitOfWork } from "../src/index.ts";
import { ids, store, testClock } from "./helpers.ts";

const at = (hour: number) => Date.parse(`2026-12-21T00:00:00Z`) + hour * 3_600_000;
const event = (id: string, from: number, to: number, more: Partial<BridgeEvent> = {}): BridgeEvent =>
  ({ id, calendarId: "c", title: id, startAt: at(from), endAt: at(to), startDate: null, endDate: null, repeats: false, blockId: null, ...more });

/** A calendar in memory, standing in for the one of macOS. */
function fake() {
  const events = new Map<string, BridgeEvent>();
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
      return saved;
    },
    remove: async (id) => void events.delete(id),
  };
  return { bridge, events };
}

function setup(t: TestContext) {
  const uow = new SqliteUnitOfWork(store(t).ready().db, eventRegistry);
  const calendar = fake();
  return { calendar, planner: new Planner({ uow, clock: testClock(at(0)), ids }, calendar.bridge) };
}

test("nothing is read before the owner allows it; then chosen calendars are read, holidays left out", async (t) => {
  const { calendar, planner } = setup(t);
  calendar.events.set("a", event("a", 9, 10, { repeats: true }));
  calendar.events.set("h", event("święto", 0, 24, { calendarId: "h" }));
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

test("the model's plan keeps only blocks that fit the free time and do not overlap", async () => {
  const day = new Date(2026, 11, 21);
  const local = (h: number, m = 0) => new Date(2026, 11, 21, h, m).getTime();
  assert.equal(freeWindows(local(8), local(18), [{ startAt: local(9), endAt: local(10) }]).length, 2);
  const block = (start: string, end: string) => ({ title: `${start}`, category: "work", start, end });
  const model = { chat: async () => ({ content: JSON.stringify({ blocks: [block("08:00", "09:00"), block("08:30", "09:00"), block("09:30", "11:00"), block("10:00", "12:00"), block("17:00", "19:00"), block("x", "y")] }), doneReason: "stop" }) };
  const plan = await suggestBlocks(model as never, "m", { from: day.setHours(8), to: day.setHours(18), busy: [{ startAt: local(9), endAt: local(10) }], tasks: [], wish: "" }, AbortSignal.timeout(1_000));
  assert.deepEqual(plan.map((p) => p.title), ["08:00", "10:00"]);
});
