import type { Schedule } from "@command-center/contracts";

/** Whether a schedule starts its task on this local day. */
export function runsOn(schedule: Schedule, date: Date): boolean {
  if (schedule.repeat === "daily") return true;
  return schedule.days.includes(schedule.repeat === "week" ? ((date.getDay() + 6) % 7) + 1 : date.getDate());
}
