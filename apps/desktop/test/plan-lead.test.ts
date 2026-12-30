import assert from "node:assert/strict";
import { test } from "node:test";
import type { CalendarEvent, TimeBlock } from "@command-center/contracts";
import { planLead, unseen } from "../src/plan-lead.ts";

const at = (hour: number) => new Date(2026, 11, 27, hour).getTime();
const block = (id: string, from: number, to: number, reminder: TimeBlock["reminder"] = null): TimeBlock => ({ id, title: id, category: "work", startAt: at(from), endAt: at(to), tz: "Europe/Warsaw", published: null, conflict: null, reminder });
const open = { doneAt: null, notifiedAt: null };
const ids = (blocks: TimeBlock[], reminders: TimeBlock[], due: string[], hour: number) => {
  const lead = planLead({ blocks, events: [] }, reminders, due.map((date) => ({ date, text: date })), at(hour));
  return `${lead.kind} ${"item" in lead ? ("id" in lead.item ? lead.item.id : "") : "deadline" in lead ? lead.deadline.date : ""}`.trim();
};

test("a reminder that rang leads, then what is on, then a deadline that has come, then the next entry", () => {
  const day = [block("long", 9, 12), block("inside", 10, 11), block("evening", 17, 18)];
  const rung = [block("r2", 9, 10, open), block("r1", 8, 9, open)];
  assert.equal(ids(day, rung, ["2026-12-27"], 10), "reminder r1", "the oldest one first");
  assert.equal(ids(day, [], ["2026-12-27"], 10), "now inside");
  assert.equal(ids(day, [], ["2026-12-28", "2026-12-27", "2026-12-20"], 13), "due 2026-12-20");
  assert.equal(ids(day, [], ["2026-12-28"], 13), "next evening");
  assert.equal(ids(day, [], [], 18), "free", "an entry ends at its last minute");
});

test("a reminder still ahead is next; a done one is not", () => {
  assert.equal(ids([block("r", 15, 16, open)], [block("r", 15, 16, open)], [], 13), "next r");
  assert.equal(ids([block("r", 15, 16, { doneAt: 1, notifiedAt: 1 })], [], [], 13), "free");
});

test("an all-day event leads only when nothing with an hour does, and until its last day ends", () => {
  const trip: CalendarEvent = { calendarId: "c", eventId: "trip", title: "trip", category: "private", startAt: at(0), endAt: at(48), startDate: "2026-12-27", endDate: "2026-12-29" };
  const kind = (blocks: TimeBlock[], day: number) => planLead({ blocks, events: [trip] }, [], [], new Date(2026, 11, day, 12).getTime()).kind;
  assert.equal(kind([], 26), "day");
  assert.equal(kind([], 28), "day");
  assert.equal(kind([], 29), "free", "`endDate` is the first day after");
  assert.equal(kind([block("evening", 17, 18)], 27), "next");
});

test("an empty week is free only when a calendar was read", () => {
  const calendar = { id: "c", account: "a", name: "n", category: "work" as const, selected: true, writable: true, syncedAt: 1 };
  const read = { access: "granted" as const, error: null, calendars: [calendar] };
  assert.equal(unseen(read), null);
  assert.equal(unseen({ ...read, calendars: [{ ...calendar, selected: false }] }), "Żaden kalendarz nie jest włączony.");
  for (const access of ["denied", "notDetermined", "unavailable"] as const) assert.equal(unseen({ ...read, access }), "Kalendarz nie jest połączony.");
  assert.equal(unseen({ ...read, access: "unknown" }), "Czytam kalendarz…");
  assert.equal(unseen({ ...read, access: "unknown", error: "x" }), "Nie udało się odczytać kalendarza.");
  assert.equal(unseen({ ...read, access: "notDetermined", error: "x" }), "Nie udało się odczytać kalendarza.");
});
