import type { Database } from "../sqlite/database.ts";
import type { Logger } from "../logger.ts";
import { listProcesses, type ProcessInfo, signalGroup } from "./process-table.ts";

/** Tolerance for a child whose exact start time was not stored before the runtime died. */
const spawnToleranceMs = 2_000;
/** The instance writes `last_seen_at` every 5 s, so it may have lived slightly longer than recorded. */
const lastSeenToleranceMs = 10_000;

export interface RecordedChild {
  pid: number;
  spawnedAt: number;
  processStartedAt: number | null;
  instanceLastSeenAt: number;
}

/**
 * Decides whether the recorded process group is still ours, because the OS reuses PIDs.
 *
 * Leader alive: PID and start time must match. Leader gone: the record was still open when the runtime
 * died, so the leader was alive then, and every group member started before that moment is a descendant.
 */
export function survivingMembers(child: RecordedChild, processes: readonly ProcessInfo[]): ProcessInfo[] {
  const group = processes.filter((p) => p.pgid === child.pid);
  const leader = processes.find((p) => p.pid === child.pid);
  if (leader) {
    const same =
      child.processStartedAt !== null
        ? leader.startedAt === child.processStartedAt
        : Math.abs(leader.startedAt - child.spawnedAt) <= spawnToleranceMs;
    return same && leader.pgid === child.pid ? group : [];
  }
  const diedBefore = child.instanceLastSeenAt + lastSeenToleranceMs;
  return group.every((p) => p.startedAt <= diedBefore) ? group : [];
}

/** Kills children left by instances that died together with the host (S1 FAIL case). Returns the number killed. */
export function reapSurvivors(db: Database, now: number, logger: Logger, processes = listProcesses()): number {
  const rows = db.all(
    `SELECT c.id, c.label, c.pid, c.spawned_at, c.process_started_at, i.last_seen_at
     FROM child_processes c JOIN runtime_instances i ON i.id = c.instance_id WHERE c.ended_at IS NULL`,
  );
  let killed = 0;
  for (const row of rows) {
    const pid = Number(row["pid"]);
    const survivors = survivingMembers(
      {
        pid,
        spawnedAt: Number(row["spawned_at"]),
        processStartedAt: row["process_started_at"] === null ? null : Number(row["process_started_at"]),
        instanceLastSeenAt: Number(row["last_seen_at"]),
      },
      processes,
    );
    const reaped = survivors.length > 0 && signalGroup(pid, "SIGKILL");
    if (reaped) {
      killed += survivors.length;
      logger.warn("reaped orphaned process group", { label: row["label"], pgid: pid, processes: survivors.length });
    }
    db.run("UPDATE child_processes SET ended_at = ?, outcome = ? WHERE id = ?", now, reaped ? "reaped" : "gone", String(row["id"]));
  }
  return killed;
}
