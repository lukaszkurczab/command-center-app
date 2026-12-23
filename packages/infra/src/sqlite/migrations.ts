import { createHash } from "node:crypto";
import { AppError, errorMessage } from "@command-center/core";
import type { Database } from "./database.ts";
import type { Migration } from "./schema.ts";

export { migrations, type Migration } from "./schema.ts";

const checksum = (migration: Migration) => createHash("sha256").update(migration.sql).digest("hex");

export function schemaVersion(db: Database): number {
  if (!db.hasTable("schema_migrations")) return 0;
  return Number(db.get("SELECT max(version) AS version FROM schema_migrations")?.["version"] ?? 0);
}

/** Migrations not applied yet. Refuses a database from a newer app and an edited migration. */
export function pendingMigrations(db: Database, migrations: readonly Migration[]): Migration[] {
  if (!db.hasTable("schema_migrations")) return [...migrations];
  const applied = new Map(
    db.all("SELECT version, checksum FROM schema_migrations").map((r) => [Number(r["version"]), String(r["checksum"])]),
  );
  for (const [version, sum] of applied) {
    const known = migrations.find((m) => m.version === version);
    if (!known) throw new AppError("SCHEMA_TOO_NEW", `Database has schema version ${version}, unknown to this app`);
    if (checksum(known) !== sum) throw new AppError("MIGRATION_FAILED", `Migration ${version} changed after it was applied`);
  }
  return migrations.filter((m) => !applied.has(m.version));
}

export function applyMigrations(db: Database, pending: readonly Migration[], now: number): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT`);
  // Table rebuilds need foreign keys off, and the pragma is ignored inside a transaction.
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    for (const migration of pending) {
      try {
        db.transaction(() => {
          db.exec(migration.sql);
          const violations = db.all("PRAGMA foreign_key_check");
          if (violations.length > 0) throw new Error(`${violations.length} foreign key violations`);
          db.run(
            "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
            migration.version, migration.name, checksum(migration), now,
          );
        });
      } catch (error) {
        throw new AppError(
          "MIGRATION_FAILED",
          `Migration ${migration.version} (${migration.name}) failed: ${errorMessage(error)}`,
          { version: migration.version },
          { cause: error },
        );
      }
    }
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}
