import type { ApprovalMode, Backup, ClaudeProviderStatus } from "@command-center/contracts";

export type SettingsLead = "unread" | "claude" | "backup" | "loading" | ApprovalMode;

/** What stands in front: a fault first, otherwise how much Claude may do without asking. A state that is not known yet is no fault. */
export function settingsLead(known: { mode: ApprovalMode | undefined; unread: boolean; provider: ClaudeProviderStatus["status"] | undefined; lastBackupAt: number | null }): SettingsLead {
  if (known.unread) return "unread";
  if (known.provider === "disconnected" || known.provider === "degraded") return "claude";
  if (known.lastBackupAt === null) return "backup";
  return known.mode ?? "loading";
}

/** The copies of each of the last days, the oldest day first and today last. */
export function backupDays(backups: readonly Backup[], now: number, count: number): { date: Date; backups: Backup[] }[] {
  const today = new Date(now);
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (count - 1 - i));
    return { date, backups: backups.filter((b) => new Date(b.createdAt).toDateString() === date.toDateString()) };
  });
}
