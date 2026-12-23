import type { Schedule } from "@command-center/contracts";

type When = Pick<Schedule, "time" | "repeat" | "days">;

/** The schedule's moment on the day `offset` days from `now`, in the Mac's local time; null when it skips that day. */
const slot = ({ time, repeat, days }: When, now: number, offset: number): number | null => {
  const [hours, minutes] = time.split(":").map(Number);
  const day = new Date(now);
  day.setDate(day.getDate() + offset);
  day.setHours(hours!, minutes!, 0, 0);
  const wanted = repeat === "daily" || days.includes(repeat === "week" ? ((day.getDay() + 6) % 7) + 1 : day.getDate());
  return wanted ? day.getTime() : null;
};
// Two months: from the 31st of January the next 31st is 59 days away.
const offsets = Array.from({ length: 63 }, (_, i) => i);

/** The latest scheduled moment that has come. Compared with the last start, so times missed while the app was closed make one start, not many. */
export const lastDue = (when: When, now: number): number | null => offsets.map((i) => slot(when, now, -i)).find((at) => at !== null && at <= now) ?? null;
export const nextDue = (when: When, now: number): number | null => offsets.map((i) => slot(when, now, i)).find((at) => at !== null && at > now) ?? null;
