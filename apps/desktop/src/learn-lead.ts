import { locale, tr } from "@command-center/contracts";
import type { LearningView } from "@command-center/contracts";

/** What the screen says when it shows no task: only what the reading supports, so a skipped or unreadable task is never "nothing to do". */
export function noTask(view: Pick<LearningView, "upcoming" | "problems">, skipped: number): string {
  if (skipped > 0) return tr("Nie ma innego zadania.", "There is no other exercise.");
  if (view.problems.length > 0) return tr("Części zadań nie udało się odczytać.", "Some exercises could not be read.");
  return view.upcoming ? tr("Na dziś nie ma nic do zrobienia.", "Nothing to do for today.") : tr("Nie ma zadań do zrobienia.", "No exercises to do.");
}

const relative = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });
/** A day written as YYYY-MM-DD, as "za 3 dni, 30 grudnia". Rounded, because a day of a clock change has 23 or 25 hours. */
export function dayAhead(day: string, now: Date): string {
  const date = new Date(`${day}T00:00:00`);
  const days = Math.round((date.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  return `${relative.format(days, "day")}, ${date.toLocaleDateString(locale(), { day: "numeric", month: "long" })}`;
}
