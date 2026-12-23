import {
  chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Backup, BackupKind } from "@command-center/contracts";
import { AppError, errorMessage, isDailyBackupDue, selectBackupsToPrune } from "@command-center/core";
import { Database } from "./database.ts";

const pattern = /^command-center-(\d+)-(daily|manual|pre-migration)\.db$/;

export class BackupStore {
  readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }

  /** Newest first. The file name carries all metadata, because the database may be unreadable. */
  list(): Backup[] {
    return readdirSync(this.directory)
      .flatMap((fileName): Backup[] => {
        const match = pattern.exec(fileName);
        if (!match) return [];
        const { size } = statSync(join(this.directory, fileName));
        return [{ fileName, kind: match[2] as BackupKind, createdAt: Number(match[1]), sizeBytes: size }];
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /** `VACUUM INTO` writes a consistent copy of a live WAL database, unlike a file copy. */
  create(db: Database, kind: BackupKind, now: number): Backup {
    const taken = new Set(this.list().map((b) => b.createdAt));
    let createdAt = now;
    while (taken.has(createdAt)) createdAt++;
    const fileName = `command-center-${createdAt}-${kind}.db`;
    const target = join(this.directory, fileName);
    const partial = `${target}.partial`;
    rmSync(partial, { force: true });
    try {
      db.run("VACUUM INTO ?", partial);
      chmodSync(partial, 0o600);
      assertSound(partial);
      syncFile(partial);
      renameSync(partial, target);
    } catch (error) {
      rmSync(partial, { force: true });
      throw error;
    }
    return { fileName, kind, createdAt, sizeBytes: statSync(target).size };
  }

  createDailyIfDue(db: Database, now: number): Backup | null {
    if (!isDailyBackupDue(this.list(), now)) return null;
    const backup = this.create(db, "daily", now);
    this.prune();
    return backup;
  }

  prune(): void {
    for (const backup of selectBackupsToPrune(this.list())) rmSync(join(this.directory, backup.fileName));
  }

  /** Full path of an existing, sound backup. Accepts only names produced by this store. */
  resolve(fileName: string): string {
    const path = join(this.directory, fileName);
    if (!pattern.test(fileName) || !existsSync(path)) throw new AppError("NOT_FOUND", "Backup does not exist", { fileName });
    assertSound(path);
    return path;
  }
}

function assertSound(path: string): void {
  let problems: string[];
  try {
    const db = new Database(path, { readOnly: true });
    try {
      problems = db.hasTable("schema_migrations") ? db.checkIntegrity() : ["not a Command Center database"];
    } finally {
      db.close();
    }
  } catch (error) {
    problems = [errorMessage(error)];
  }
  if (problems.length > 0) throw new AppError("BACKUP_INVALID", "Backup is damaged", { problems: problems.slice(0, 5) });
}

function syncFile(path: string): void {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

const stagedPath = (dbPath: string) => `${dbPath}.restoring`;

/**
 * Replaces a closed database with a backup. The staged file is the commit point: once it carries its
 * final name, `completePendingRestore` finishes the swap even if the process dies half way.
 */
export function restoreDatabase(dbPath: string, backupPath: string, now: number): void {
  const staged = stagedPath(dbPath);
  copyFileSync(backupPath, `${staged}.partial`);
  chmodSync(`${staged}.partial`, 0o600);
  syncFile(`${staged}.partial`);
  renameSync(`${staged}.partial`, staged);
  completePendingRestore(dbPath, now);
}

export function completePendingRestore(dbPath: string, now: number): boolean {
  const staged = stagedPath(dbPath);
  if (!existsSync(staged)) return false;
  quarantineDatabase(dbPath, now);
  renameSync(staged, dbPath);
  syncFile(dirname(dbPath));
  return true;
}

/** Moves the database and its WAL aside; a leftover WAL would be replayed into the restored file. Never deletes. */
export function quarantineDatabase(dbPath: string, now: number): void {
  const files = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].filter((f) => existsSync(f));
  if (files.length === 0) return;
  const directory = join(dirname(dirname(dbPath)), "quarantine", String(now));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const file of files) renameSync(file, join(directory, basename(file)));
}
