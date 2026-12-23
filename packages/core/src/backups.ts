import type { Backup } from "@command-center/contracts";

const day = 86_400_000;
const dailyCopies = 7;
const weeklyCopies = 4;
const preMigrationCopies = 5;

const dayOf = (time: number) => Math.floor(time / day);
/** Weeks start on Monday; 1970-01-01 was a Thursday. */
const weekOf = (time: number) => Math.floor((dayOf(time) + 3) / 7);

export function isDailyBackupDue(backups: readonly Backup[], now: number): boolean {
  return !backups.some((b) => b.kind === "daily" && dayOf(b.createdAt) === dayOf(now));
}

/** Keeps 7 daily and 4 weekly copies and the last few pre-migration ones. Manual backups are never pruned. */
export function selectBackupsToPrune(backups: readonly Backup[]): Backup[] {
  const newestFirst = [...backups].sort((a, b) => b.createdAt - a.createdAt);
  const keep = new Set<Backup>(newestFirst.filter((b) => b.kind === "manual"));
  newestFirst.filter((b) => b.kind === "pre-migration").slice(0, preMigrationCopies).forEach((b) => keep.add(b));

  const days = new Set<number>();
  const weeks = new Set<number>(); // including the weeks already covered by daily copies
  let weekly = 0;
  for (const backup of newestFirst.filter((b) => b.kind === "daily")) {
    const backupDay = dayOf(backup.createdAt);
    if (days.has(backupDay)) continue;
    const week = weekOf(backup.createdAt);
    if (days.size < dailyCopies) {
      days.add(backupDay);
    } else if (!weeks.has(week) && weekly < weeklyCopies) {
      weekly++;
    } else {
      continue;
    }
    weeks.add(week);
    keep.add(backup);
  }
  return newestFirst.filter((b) => !keep.has(b));
}
