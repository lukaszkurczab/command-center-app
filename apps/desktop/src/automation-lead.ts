import { locale, tr } from "@command-center/contracts";
import type { Automation, Schedule } from "@command-center/contracts";
import { runsOn } from "./schedule.ts";

export const nextOf = (a: Automation) => (a.nextAt ? Date.parse(a.nextAt) : Infinity);

/** The task in front of the screen: one whose last start failed, otherwise the one that starts next by itself. */
export function leadTask(tasks: readonly Automation[]): Automation | null {
  const [first] = [...tasks].sort((a, b) => Number(!a.failure) - Number(!b.failure) || nextOf(a) - nextOf(b));
  return first && (first.failure || first.nextAt) ? first : null;
}

/** The runtime keeps the reason of a failed start as the error's own words; these two are what a start by itself can meet. */
const startFailures: Record<string, string> = {
  "Repository is not connected": tr("Repozytorium tego zadania nie jest już podłączone. Wybierz inne albo podłącz je ponownie w Ustawieniach.", "This task's repository is no longer connected. Choose another one or connect it again in Settings."),
  "The prompt is empty or too long": tr("Treść zadania jest pusta albo za długa.", "The task's instructions are empty or too long."),
};
export const startFailure = (reason: string): string => startFailures[reason] ?? reason;

export type TaskState = "failed" | "on" | "off" | "none";
export const taskState = (a: Automation): TaskState => (a.failure ? "failed" : !a.schedule ? "none" : a.schedule.enabled ? "on" : "off");

/** What starts by itself stands first, by its hour; what waits for the owner's hand stands last. */
export const byHour = (tasks: readonly Automation[]): Automation[] => {
  const key = (a: Automation) => `${a.schedule ? (a.schedule.enabled ? 0 : 1) : 2} ${a.schedule?.time ?? ""} ${a.id}`;
  return [...tasks].sort((a, b) => key(a).localeCompare(key(b)));
};

type DayState = "off" | "done" | "failed" | "past" | "next" | "due" | null;
/** The days of one task; `soonest` is the next start of all the tasks. A failed start is not repeated before the next hour, so it belongs to the last one that is gone. */
export function weekStates(task: Automation, dates: readonly Date[], now: number, soonest: number): DayState[] {
  const states = dates.map((date) => dayState(task, date, now, soonest));
  const last = states.lastIndexOf("past");
  return task.failure ? states.map((s, i) => (i === last ? "failed" : s)) : states;
}
/** "past" says only that the hour is gone: the app keeps the last start, not all of them. */
function dayState({ schedule, lastAt }: Automation, date: Date, now: number, soonest: number): DayState {
  if (!schedule || !runsOn(schedule, date)) return null;
  if (!schedule.enabled) return "off";
  const [hour, minute] = schedule.time.split(":").map(Number);
  const at = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute).getTime();
  const last = lastAt ? new Date(lastAt) : null;
  if (last && last.toDateString() === date.toDateString() && last.getTime() >= at) return "done";
  return at < now ? "past" : at === soonest ? "next" : "due";
}

export const weekdays = [tr("Pn", "Mon"), tr("Wt", "Tue"), tr("Śr", "Wed"), tr("Cz", "Thu"), tr("Pt", "Fri"), tr("So", "Sat"), tr("Nd", "Sun")];
export const repeatText = ({ repeat, days }: Schedule): string =>
  repeat === "daily" ? tr("codziennie", "every day")
    : repeat === "month" ? tr(`${days.join(", ")} dnia miesiąca`, `day ${days.join(", ")} of the month`)
      : days.join() === "1,2,3,4,5" ? tr("Pn–Pt", "Mon–Fri") : days.map((d) => weekdays[d - 1]).join(", ");

const onDay = [tr("w niedzielę", "on Sunday"), tr("w poniedziałek", "on Monday"), tr("we wtorek", "on Tuesday"), tr("w środę", "on Wednesday"), tr("w czwartek", "on Thursday"), tr("w piątek", "on Friday"), tr("w sobotę", "on Saturday")];
/** "jutro o 06:30", "w piątek o 08:00", and a date when the weekday alone could mean another week. */
export function whenText(iso: string, now: number): string {
  const at = new Date(iso);
  const midnight = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = (midnight(at) - midnight(new Date(now))) / 86_400_000;
  const day = days === 0 ? tr("dziś", "today") : days === 1 ? tr("jutro", "tomorrow") : days === -1 ? tr("wczoraj", "yesterday")
    : days > 1 && days < 7 ? onDay[at.getDay()]! : at.toLocaleDateString(locale(), { day: "numeric", month: "long" });
  const clock = at.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  return tr(`${day} o ${clock}`, `${day} at ${clock}`);
}
