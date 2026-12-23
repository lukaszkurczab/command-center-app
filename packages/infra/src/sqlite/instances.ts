import type { Database } from "./database.ts";

export type PreviousShutdown = "first_start" | "clean" | "unclean";

export function previousShutdown(db: Database): PreviousShutdown {
  if (!db.hasTable("runtime_instances")) return "first_start";
  const last = db.get("SELECT stopped_at FROM runtime_instances ORDER BY started_at DESC, rowid DESC LIMIT 1");
  if (!last) return "first_start";
  return last["stopped_at"] === null ? "unclean" : "clean";
}

/** The row may exist already: a backup taken by this instance contains it, and a restore brings it back. */
export function recordInstanceStart(db: Database, id: string, pid: number, now: number): void {
  db.run(
    `INSERT INTO runtime_instances (id, pid, started_at, last_seen_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET started_at = excluded.started_at, last_seen_at = excluded.last_seen_at, stopped_at = NULL`,
    id, pid, now, now,
  );
}
export function touchInstance(db: Database, id: string, now: number): void {
  db.run("UPDATE runtime_instances SET last_seen_at = ? WHERE id = ?", now, id);
}
export function recordInstanceStop(db: Database, id: string, now: number): void {
  db.run("UPDATE runtime_instances SET stopped_at = ?, last_seen_at = ? WHERE id = ?", now, now, id);
}
