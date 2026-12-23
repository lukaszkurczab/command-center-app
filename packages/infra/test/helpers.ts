import { randomUUIDv7 } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { eventRegistry, type NewDomainEvent } from "@command-center/contracts";
import { BackupStore, Database, type Migration, migrations, openStore, silentLogger, SqliteUnitOfWork } from "../src/index.ts";

export function tempDir(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "cc-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function testClock(start = 1_000_000) {
  return { time: start, now() { return this.time; } };
}
export const ids = { next: () => randomUUIDv7() };

export function store(t: TestContext, root = tempDir(t)) {
  const dbPath = join(root, "data", "command-center.db");
  const backups = new BackupStore(join(root, "backups"));
  const open = (options: { migrations?: readonly Migration[]; now?: number; allowFresh?: boolean } = {}) => {
    const opened = openStore({ dbPath, backups, migrations, now: 1_000, logger: silentLogger, reap: () => {}, ...options });
    if (opened.kind === "ready") t.after(() => opened.db.close());
    return opened;
  };
  const ready = (options: Parameters<typeof open>[0] = {}) => {
    const opened = open(options);
    if (opened.kind !== "ready") throw new Error(`recovery: ${opened.recovery.detail}`);
    return opened;
  };
  return { root, dbPath, backups, open, ready };
}

export function memoryStore(t: TestContext): { db: Database; uow: SqliteUnitOfWork } {
  const { db } = store(t).ready();
  return { db, uow: new SqliteUnitOfWork(db, eventRegistry) };
}

export function event(overrides: Partial<NewDomainEvent> = {}): NewDomainEvent {
  const id = randomUUIDv7();
  return {
    id, eventType: "repository.connected", eventVersion: 1, occurredAt: 1, recordedAt: 2,
    source: { type: "user", id: "owner" }, entity: { type: "repository", id: randomUUIDv7(), version: 1 },
    projectId: null, correlationId: id, causationId: null, executionId: null, idempotencyKey: null,
    payload: { name: "a", localPath: "/a" }, evidenceIds: [], ...overrides,
  };
}

export function gitDir(root: string, name: string): string {
  const directory = join(root, name);
  mkdirSync(join(directory, ".git"), { recursive: true });
  return directory;
}
