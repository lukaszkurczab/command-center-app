import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { AppError } from "@command-center/core";
import { isBusyError } from "./database.ts";

/**
 * Guarantees a single runtime per data directory. Node has no flock, but an exclusive SQLite
 * transaction on a separate file takes an OS file lock that disappears with the process, even after SIGKILL.
 */
export class InstanceLock {
  readonly #db: DatabaseSync;
  private constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Waits, because a runtime orphaned by a killed host needs a moment to notice and exit. */
  static async acquire(path: string, timeoutMs: number): Promise<InstanceLock> {
    const db = new DatabaseSync(path, { timeout: 0 });
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        db.exec("BEGIN EXCLUSIVE");
        return new InstanceLock(db);
      } catch (error) {
        if (!isBusyError(error) || Date.now() >= deadline) {
          db.close();
          if (!isBusyError(error)) throw error;
          throw new AppError("ALREADY_RUNNING", "Another Command Center runtime is using this data directory");
        }
      }
      await sleep(100);
    }
  }

  release(): void {
    if (this.#db.isOpen) this.#db.close();
  }
}
