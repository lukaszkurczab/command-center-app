import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";

export type Row = Record<string, SQLOutputValue>;

const SQLITE_BUSY = 5;
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

/** Thin wrapper over the built-in `node:sqlite`; the runtime is its only user (ADR-014). */
export class Database {
  readonly path: string;
  readonly #db: DatabaseSync;
  #inTransaction = false;

  constructor(path: string, options: { readOnly?: boolean } = {}) {
    this.path = path;
    this.#db = new DatabaseSync(path, { readOnly: options.readOnly ?? false, timeout: 5000 });
    if (!options.readOnly) {
      try {
        this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
        this.#db.exec("PRAGMA secure_delete = ON"); // deleted content is overwritten, not just unlinked
      } catch (error) {
        this.#db.close();
        throw error;
      }
    }
  }

  exec(sql: string): void {
    this.#db.exec(sql);
  }
  run(sql: string, ...params: SQLInputValue[]): { changes: number; lastInsertRowid: number } {
    const result = this.#db.prepare(sql).run(...params);
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }
  get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.#db.prepare(sql).get(...params);
  }
  all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.#db.prepare(sql).all(...params);
  }

  /** Empties the write-ahead log, which may still hold older versions of changed rows. */
  truncateLog(): void {
    this.#db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  /** Nested calls are a programming error: the outer commit would no longer mean what its caller thinks. */
  transaction<T>(work: () => T): T {
    if (this.#inTransaction) throw new Error("Nested transaction");
    this.#db.exec("BEGIN IMMEDIATE");
    this.#inTransaction = true;
    try {
      const result = work();
      if (result instanceof Promise) throw new Error("A transaction must be synchronous");
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      // SQLite may already have rolled back by itself (for example on a full disk).
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    } finally {
      this.#inTransaction = false;
    }
  }

  hasTable(name: string): boolean {
    return this.get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", name) !== undefined;
  }

  /** Returns the problems found; an empty list means the database is sound. */
  checkIntegrity(): string[] {
    const problems = this.all("PRAGMA integrity_check").map((r) => String(r["integrity_check"])).filter((r) => r !== "ok");
    const orphans = this.all("PRAGMA foreign_key_check").map((r) => `foreign key violation in ${String(r["table"])}`);
    return [...problems, ...orphans];
  }

  close(): void {
    if (this.#db.isOpen) this.#db.close();
  }
}

function sqliteCode(error: unknown): number | null {
  if (!(error instanceof Error) || !("errcode" in error) || typeof error.errcode !== "number") return null;
  return error.errcode & 0xff; // extended result codes keep the primary code in the low byte
}
export const isBusyError = (error: unknown): boolean => sqliteCode(error) === SQLITE_BUSY;
export const isCorruptionError = (error: unknown): boolean =>
  [SQLITE_CORRUPT, SQLITE_NOTADB].includes(sqliteCode(error) ?? -1);
