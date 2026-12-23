import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { RuntimeStatus } from "@command-center/contracts";
import { errorMessage } from "@command-center/core";
import type { Logger } from "../logger.ts";
import { type BackupStore, completePendingRestore, restoreDatabase } from "./backups.ts";
import { Database, isCorruptionError } from "./database.ts";
import { type PreviousShutdown, previousShutdown } from "./instances.ts";
import { applyMigrations, type Migration, pendingMigrations, schemaVersion } from "./migrations.ts";

type Recovery = NonNullable<RuntimeStatus["recovery"]>;
export type OpenedStore =
  | { kind: "ready"; db: Database; previousShutdown: PreviousShutdown }
  | { kind: "recovery"; recovery: Recovery };

export interface OpenStoreOptions {
  dbPath: string;
  backups: BackupStore;
  migrations: readonly Migration[];
  now: number;
  logger: Logger;
  /** Called on the raw database before anything else touches it: survivors must die first. */
  reap: (db: Database) => void;
  /** Creates an empty database even though backups exist. */
  allowFresh?: boolean;
}

/**
 * Opens the database or reports why the owner has to decide. Throws AppError when a restart cannot
 * help (newer schema, failed migration); after a failed migration the previous database is back in place.
 */
export function openStore(options: OpenStoreOptions): OpenedStore {
  const { dbPath, backups, migrations, now, logger } = options;
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  if (completePendingRestore(dbPath, now)) logger.warn("finished an interrupted database restore");

  // An empty database created silently here would look like lost data.
  if (!existsSync(dbPath) && !options.allowFresh && backups.list().length > 0) {
    return recovery("database_missing", "The database file is missing, but backups exist");
  }

  let db: Database | undefined;
  try {
    db = new Database(dbPath);
    if (db.hasTable("child_processes")) options.reap(db);
    const previous = previousShutdown(db);
    if (previous === "unclean") {
      const problems = db.checkIntegrity();
      logger.info("integrity check after unclean shutdown", { problems: problems.length });
      if (problems.length > 0) {
        db.close();
        return recovery("database_corrupt", problems.slice(0, 5).join("; "));
      }
    }
    migrate(db, options);
    return { kind: "ready", db, previousShutdown: previous };
  } catch (error) {
    db?.close();
    if (isCorruptionError(error)) return recovery("database_corrupt", errorMessage(error));
    throw error;
  }

  function recovery(reason: Recovery["reason"], detail: string): OpenedStore {
    logger.error("database needs recovery", { reason, detail });
    return { kind: "recovery", recovery: { reason, detail } };
  }

  function migrate(database: Database, { logger }: OpenStoreOptions): void {
    const pending = pendingMigrations(database, migrations);
    if (pending.length === 0) return;
    const from = schemaVersion(database);
    const backup = from > 0 ? backups.create(database, "pre-migration", now) : null;
    try {
      applyMigrations(database, pending, now);
      logger.info("migrated database", { from, to: schemaVersion(database) });
    } catch (error) {
      if (backup) {
        database.close();
        restoreDatabase(dbPath, backups.resolve(backup.fileName), now);
        logger.error("migration failed, previous database restored", { backup: backup.fileName });
      }
      throw error;
    }
    if (backup) backups.prune();
  }
}
