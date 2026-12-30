import { tr } from "@command-center/contracts";
import type { CalendarEvent, CalendarRange, CalendarState, TimeBlock } from "@command-center/contracts";
import { iso } from "./calendar-layout.ts";

export interface Deadline { date: string; text: string }
export type Entry = TimeBlock | CalendarEvent;
export type PlanLead =
  | { kind: "reminder"; item: TimeBlock }
  | { kind: "now" | "next"; item: Entry }
  | { kind: "due"; deadline: Deadline }
  | { kind: "day"; event: CalendarEvent }
  | { kind: "free" };

/** The one thing the Plan screen puts in front: a reminder that has rung, what is on now, a deadline that has come, then what is next. An all-day event has no hour, so it leads only when nothing else does. */
export function planLead(range: Pick<CalendarRange, "blocks" | "events">, reminders: TimeBlock[], deadlines: Deadline[], now: number): PlanLead {
  const rung = reminders.filter((r) => r.startAt <= now).sort((a, b) => a.startAt - b.startAt)[0];
  if (rung) return { kind: "reminder", item: rung };
  const entries = upcoming(range, now);
  // Of two at once, the one that began last: a meeting inside a longer block is what the owner is in.
  const on = entries.filter((e) => e.startAt <= now).at(-1);
  if (on) return { kind: "now", item: on };
  const today = iso(new Date(now));
  const due = deadlines.filter((d) => d.date <= today).sort((a, b) => a.date.localeCompare(b.date))[0];
  if (due) return { kind: "due", deadline: due };
  if (entries[0]) return { kind: "next", item: entries[0] };
  const day = range.events.filter((e) => e.startDate !== null && (e.endDate ?? e.startDate) > today).sort((a, b) => a.startDate!.localeCompare(b.startDate!))[0];
  return day ? { kind: "day", event: day } : { kind: "free" };
}

/** The calendar is still to be asked after a start; a failure is an answer too. */
export const unasked = ({ access, error }: CalendarState): boolean => access === "unknown" && error === null;

/** Why an empty week may not be a free one; null when the calendar was read. A failure comes first, as access is then only the last known. */
export function unseen(state: CalendarState): string | null {
  const { access, error, calendars } = state;
  if (unasked(state)) return tr("Czytam kalendarz…", "Reading the calendar…");
  if (error !== null) return tr("Nie udało się odczytać kalendarza.", "The calendar could not be read.");
  if (access !== "granted") return tr("Kalendarz nie jest połączony.", "The calendar is not connected.");
  return calendars.some((c) => c.selected) ? null : tr("Żaden kalendarz nie jest włączony.", "No calendar is turned on.");
}

/** What is on or still ahead, in order. All-day events have no hour, and a reminder that has rung or is done is not ahead. */
export function upcoming(range: Pick<CalendarRange, "blocks" | "events">, now: number): Entry[] {
  return [
    ...range.blocks.filter((b) => (b.reminder ? b.reminder.doneAt === null && b.startAt > now : b.endAt > now)),
    ...range.events.filter((e) => e.startDate === null && e.endAt > now),
  ].sort((a, b) => a.startAt - b.startAt);
}
