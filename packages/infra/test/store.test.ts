import assert from "node:assert/strict";
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AppError } from "@command-center/core";
import {
  applyMigrations, Database, InstanceLock, migrations, recordInstanceStart, recordInstanceStop, restoreDatabase, schemaVersion,
} from "../src/index.ts";
import { store } from "./helpers.ts";

const code = (expected: string) => (error: unknown) => error instanceof AppError && error.code === expected;
const setting = (db: Database, value: string) =>
  db.run("INSERT OR REPLACE INTO application_settings VALUES ('claudePath', ?, 1)", JSON.stringify(value));
const readSetting = (db: Database) => db.get("SELECT value_json FROM application_settings")?.["value_json"];

/** Overwrites everything after the first page, as a failing disk would. The header stays readable. */
function corrupt(path: string): void {
  const bytes = readFileSync(path);
  writeFileSync(path, bytes.fill(0xab, 4096));
}

test("creates the schema with the required pragmas and no pre-migration backup", (t) => {
  const s = store(t);
  const { db, previousShutdown } = s.ready();
  assert.equal(previousShutdown, "first_start");
  assert.equal(schemaVersion(db), migrations.length);
  assert.deepEqual(
    ["journal_mode", "synchronous", "foreign_keys"].map((p) => Object.values(db.get(`PRAGMA ${p}`)!)[0]),
    ["wal", 1, 1],
  );
  assert.equal(db.get("PRAGMA busy_timeout")?.["timeout"], 5000);
  assert.equal(s.backups.list().length, 0);
});

test("transactions roll back, reject nesting and async work", (t) => {
  const { db } = store(t).ready();
  assert.throws(() => db.transaction(() => { setting(db, "x"); throw new Error("boom"); }), /boom/);
  assert.throws(() => db.transaction(() => db.transaction(() => {})), /Nested/);
  assert.throws(() => db.transaction(() => Promise.resolve()), /synchronous/);
  assert.equal(readSetting(db), undefined);
  db.transaction(() => setting(db, "y"));
  assert.equal(readSetting(db), '"y"');
});

test("a migration takes a backup first; a failed one restores it", (t) => {
  const s = store(t);
  const first = s.ready().db;
  setting(first, "before");
  first.close();

  const next = migrations.length + 1;
  const good = { version: next, name: "good", sql: "CREATE TABLE extra (id INTEGER); DELETE FROM application_settings;" };
  const bad = { version: next + 1, name: "bad", sql: "CREATE TABLE other (id INTEGER); INSERT INTO missing VALUES (1);" };
  assert.throws(() => s.open({ migrations: [...migrations, good, bad], now: 2_000 }), code("MIGRATION_FAILED"));
  assert.deepEqual(s.backups.list().map((b) => b.kind), ["pre-migration"]);

  // The good migration had already been committed, so only the backup can bring the data back.
  const { db } = s.ready();
  assert.equal(schemaVersion(db), migrations.length);
  assert.equal(db.hasTable("extra"), false);
  assert.equal(readSetting(db), '"before"');
});

test("data from the Stage 2 schema survives the helper migration", (t) => {
  const s = store(t);
  const old = s.ready({ migrations: migrations.slice(0, 1) }).db;
  setting(old, "kept");
  old.run("INSERT INTO repositories (id, provider, name, local_path, created_at, updated_at, version) VALUES ('r', 'local_git', 'a', '/a', 1, 1, 1)");
  old.close();
  const { db } = s.ready();
  assert.equal(schemaVersion(db), migrations.length);
  assert.equal(readSetting(db), '"kept"');
  assert.equal(db.get("SELECT name FROM repositories")?.["name"], "a");
  assert.deepEqual(s.backups.list().map((b) => b.kind), ["pre-migration"]);
});

test("refuses a newer schema and an edited migration", (t) => {
  const s = store(t);
  const { db } = s.ready();
  applyMigrations(db, [{ version: 99, name: "future", sql: "CREATE TABLE future (id INTEGER)" }], 1);
  db.close();
  assert.throws(() => s.open(), code("SCHEMA_TOO_NEW"));
  const other = store(t);
  other.ready().db.close();
  assert.throws(() => other.open({ migrations: [{ ...migrations[0]!, sql: "SELECT 1" }] }), code("MIGRATION_FAILED"));
});

test("a backup restores data and the event sequence, the replaced database is kept", (t) => {
  const s = store(t);
  const { db } = s.ready();
  setting(db, "old");
  db.exec("INSERT INTO sqlite_sequence (name, seq) VALUES ('events', 41)");
  const backup = s.backups.create(db, "manual", 5_000);
  setting(db, "new");
  db.close();
  assert.equal(statSync(join(s.backups.directory, backup.fileName)).mode & 0o777, 0o600);

  restoreDatabase(s.dbPath, s.backups.resolve(backup.fileName), 6_000);
  const restored = s.ready().db;
  assert.equal(readSetting(restored), '"old"');
  assert.equal(restored.get("SELECT seq FROM sqlite_sequence WHERE name = 'events'")?.["seq"], 41);
  const replaced = new Database(join(s.root, "quarantine", "6000", "command-center.db"));
  assert.equal(readSetting(replaced), '"new"');
  replaced.close();
});

test("a restore interrupted after its commit point is finished on the next start", (t) => {
  const s = store(t);
  const { db } = s.ready();
  setting(db, "old");
  const backup = s.backups.create(db, "manual", 5_000);
  setting(db, "new");
  db.close();
  copyFileSync(s.backups.resolve(backup.fileName), `${s.dbPath}.restoring`);
  rmSync(s.dbPath); // the process died between the two renames
  assert.equal(readSetting(s.ready().db), '"old"');
  assert.equal(existsSync(`${s.dbPath}.restoring`), false);
});

test("a corrupted database leads to recovery after an unclean shutdown and can be restored", (t) => {
  const s = store(t);
  const { db } = s.ready();
  recordInstanceStart(db, "a", 1, 1);
  setting(db, "kept");
  const backup = s.backups.create(db, "daily", 5_000);
  db.close();
  corrupt(s.dbPath);

  const opened = s.open();
  assert.equal(opened.kind === "recovery" && opened.recovery.reason, "database_corrupt");
  restoreDatabase(s.dbPath, s.backups.resolve(backup.fileName), 6_000);
  assert.equal(readSetting(s.ready().db), '"kept"');
});

test("a missing database is not replaced by an empty one while backups exist", (t) => {
  const s = store(t);
  const { db } = s.ready();
  s.backups.create(db, "daily", 5_000);
  db.close();
  for (const file of readdirSync(join(s.root, "data"))) rmSync(join(s.root, "data", file));
  const opened = s.open();
  assert.equal(opened.kind === "recovery" && opened.recovery.reason, "database_missing");
  assert.equal(existsSync(s.dbPath), false);
  assert.equal(s.open({ allowFresh: true }).kind, "ready");
});

test("damaged backups and foreign file names are refused", (t) => {
  const s = store(t);
  const { db } = s.ready();
  const backup = s.backups.create(db, "manual", 5_000);
  writeFileSync(join(s.backups.directory, backup.fileName), "garbage");
  assert.throws(() => s.backups.resolve(backup.fileName), code("BACKUP_INVALID"));
  assert.throws(() => s.backups.resolve("../data/command-center.db"), code("NOT_FOUND"));
});

test("detects how the previous instance ended", (t) => {
  const s = store(t);
  const a = s.ready().db;
  recordInstanceStart(a, "a", 1, 1);
  a.close();
  const b = s.ready();
  assert.equal(b.previousShutdown, "unclean");
  recordInstanceStart(b.db, "b", 2, 2);
  recordInstanceStop(b.db, "b", 3);
  b.db.close();
  assert.equal(s.ready().previousShutdown, "clean");
});

test("only one runtime can hold the lock", async (t) => {
  const path = join(store(t).root, "runtime.lock");
  const first = await InstanceLock.acquire(path, 0);
  await assert.rejects(InstanceLock.acquire(path, 150), code("ALREADY_RUNNING"));
  first.release();
  (await InstanceLock.acquire(path, 0)).release();
});
