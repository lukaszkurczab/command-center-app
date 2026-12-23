import {
  type DomainEvent, defaultSettings, type EventRegistry, type EventSource, type Evidence, evidenceSchema,
  type NewDomainEvent, type Repository, repositorySchema, type Settings, settingsSchema, workflowConfigSchema,
} from "@command-center/contracts";
import {
  AppError, type AuditRecord, type AuditStore, type EventStore, type EvidenceStore, type RepositoryStore,
  type SettingsStore, type Transaction, type UnitOfWork, type WorkflowStore,
} from "@command-center/core";
import type { Database, Row } from "./database.ts";
import { calendarStore } from "./calendar-store.ts";
import { createClaudeStores } from "./claude-stores.ts";
import { createHelperStores } from "./helper-stores.ts";

class SqliteRepositoryStore implements RepositoryStore {
  readonly #db: Database;
  constructor(db: Database) {
    this.#db = db;
  }
  list(): Repository[] {
    return this.#db.all("SELECT * FROM repositories ORDER BY name COLLATE NOCASE, local_path").map(toRepository);
  }
  get(id: string): Repository | null {
    const row = this.#db.get("SELECT * FROM repositories WHERE id = ?", id);
    return row ? toRepository(row) : null;
  }
  findByPath(localPath: string): Repository | null {
    const row = this.#db.get("SELECT * FROM repositories WHERE local_path = ?", localPath);
    return row ? toRepository(row) : null;
  }
  insert(r: Repository): void {
    this.#db.run(
      `INSERT INTO repositories (id, project_id, provider, name, local_path, remote_url, external_id, default_branch,
        last_indexed_at, last_commit_at, created_at, updated_at, disconnected_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.id, r.projectId, r.provider, r.name, r.localPath, r.remoteUrl, r.externalId, r.defaultBranch,
      r.lastIndexedAt, r.lastCommitAt, r.createdAt, r.updatedAt, r.disconnectedAt, r.version,
    );
  }
  update(r: Repository): void {
    const { changes } = this.#db.run(
      `UPDATE repositories SET project_id = ?, name = ?, local_path = ?, remote_url = ?, external_id = ?,
        default_branch = ?, last_indexed_at = ?, last_commit_at = ?, updated_at = ?, disconnected_at = ?, version = ?
       WHERE id = ? AND version = ?`,
      r.projectId, r.name, r.localPath, r.remoteUrl, r.externalId, r.defaultBranch, r.lastIndexedAt, r.lastCommitAt,
      r.updatedAt, r.disconnectedAt, r.version, r.id, r.version - 1,
    );
    if (changes === 0) throw new AppError("CONFLICT", "Repository was changed in the meantime", { id: r.id });
  }
}

function toRepository(row: Row): Repository {
  return repositorySchema.parse({
    id: row["id"],
    projectId: row["project_id"],
    provider: row["provider"],
    name: row["name"],
    localPath: row["local_path"],
    remoteUrl: row["remote_url"],
    externalId: row["external_id"],
    defaultBranch: row["default_branch"],
    lastIndexedAt: row["last_indexed_at"],
    lastCommitAt: row["last_commit_at"],
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
    disconnectedAt: row["disconnected_at"],
    version: row["version"],
  });
}

class SqliteSettingsStore implements SettingsStore {
  readonly #db: Database;
  constructor(db: Database) {
    this.#db = db;
  }
  get(): Settings {
    const stored = this.#db.all("SELECT key, value_json FROM application_settings");
    const values = Object.fromEntries(stored.map((r) => [String(r["key"]), JSON.parse(String(r["value_json"]))]));
    return settingsSchema.parse({ ...defaultSettings, ...values });
  }
  set<K extends keyof Settings>(key: K, value: Settings[K], now: number): void {
    const parsed = settingsSchema.shape[key].parse(value);
    this.#db.run(
      `INSERT INTO application_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      key, JSON.stringify(parsed), now,
    );
  }
}

function workflowStore(db: Database): WorkflowStore {
  const read = (row: Row | undefined) => (row ? { version: Number(row["version"]), config: workflowConfigSchema.parse(JSON.parse(String(row["config_json"]))) } : null);
  return {
    latest: () => read(db.get("SELECT version, config_json FROM workflow_versions ORDER BY version DESC LIMIT 1")),
    get: (version) => read(db.get("SELECT version, config_json FROM workflow_versions WHERE version = ?", version)),
    list: (limit) => db.all("SELECT version, saved_at, note FROM workflow_versions ORDER BY version DESC LIMIT ?", limit)
      .map((r) => ({ version: Number(r["version"]), savedAt: Number(r["saved_at"]), note: String(r["note"]) })),
    insert: (config, note, now) => db.run("INSERT INTO workflow_versions (saved_at, note, config_json) VALUES (?, ?, ?)", now, note, JSON.stringify(workflowConfigSchema.parse(config))).lastInsertRowid,
  };
}

export class SqliteEventStore implements EventStore {
  readonly #db: Database;
  readonly #registry: EventRegistry;
  constructor(db: Database, registry: EventRegistry) {
    this.#db = db;
    this.#registry = registry;
  }
  append(event: NewDomainEvent): DomainEvent {
    const payload = this.#registry.validateNew(event.eventType, event.eventVersion, event.payload);
    const { lastInsertRowid: seq } = this.#db.run(
      `INSERT INTO events (id, event_type, event_version, occurred_at, recorded_at, source_type, source_id, entity_type,
        entity_id, entity_version, project_id, correlation_id, causation_id, execution_id, idempotency_key, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      event.id, event.eventType, event.eventVersion, event.occurredAt, event.recordedAt, event.source.type,
      event.source.id, event.entity.type, event.entity.id, event.entity.version, event.projectId, event.correlationId,
      event.causationId, event.executionId, event.idempotencyKey, JSON.stringify(payload),
    );
    for (const id of event.evidenceIds) {
      this.#db.run("INSERT INTO event_evidence (event_seq, evidence_id) VALUES (?, ?)", seq, id);
    }
    return { ...event, payload, seq };
  }

  lastSeq(): number {
    return Number(this.#db.get("SELECT max(seq) AS seq FROM events")?.["seq"] ?? 0);
  }

  /** The row is returned unparsed, so a consumer can record a failure against its `seq`. */
  nextAfter(seq: number, eventTypes: readonly string[] | "all"): { seq: number; parse: () => DomainEvent } | null {
    const filter = eventTypes === "all" ? "" : `AND event_type IN (${eventTypes.map(() => "?").join(", ")})`;
    const types = eventTypes === "all" ? [] : eventTypes;
    const row = this.#db.get(`SELECT * FROM events WHERE seq > ? ${filter} ORDER BY seq LIMIT 1`, seq, ...types);
    return row ? { seq: Number(row["seq"]), parse: () => this.#toEvent(row) } : null;
  }

  #toEvent(row: Row): DomainEvent {
    const seq = Number(row["seq"]);
    const eventType = String(row["event_type"]);
    const read = this.#registry.read(eventType, Number(row["event_version"]), JSON.parse(String(row["payload_json"])));
    const text = (column: string) => (row[column] === null ? null : String(row[column]));
    return {
      seq,
      id: String(row["id"]),
      eventType,
      eventVersion: read.eventVersion,
      occurredAt: Number(row["occurred_at"]),
      recordedAt: Number(row["recorded_at"]),
      source: { type: row["source_type"] as EventSource["type"], id: String(row["source_id"]) },
      entity: { type: String(row["entity_type"]), id: String(row["entity_id"]), version: Number(row["entity_version"]) },
      projectId: text("project_id"),
      correlationId: String(row["correlation_id"]),
      causationId: text("causation_id"),
      executionId: text("execution_id"),
      idempotencyKey: text("idempotency_key"),
      payload: read.payload,
      evidenceIds: this.#db
        .all("SELECT evidence_id FROM event_evidence WHERE event_seq = ? ORDER BY evidence_id", seq)
        .map((r) => String(r["evidence_id"])),
    };
  }
}

class SqliteEvidenceStore implements EvidenceStore {
  readonly #db: Database;
  constructor(db: Database) {
    this.#db = db;
  }
  get(id: string): Evidence | null {
    const row = this.#db.get("SELECT * FROM evidence WHERE id = ?", id);
    if (!row) return null;
    return evidenceSchema.parse({
      id: row["id"],
      entityType: row["entity_type"],
      entityId: row["entity_id"],
      sourceType: row["source_type"],
      sourceId: row["source_id"],
      sourceUri: row["source_uri"],
      claim: row["claim"],
      observedAt: row["observed_at"],
      confidence: row["confidence"],
      producedByType: row["produced_by_type"],
      producedById: row["produced_by_id"],
      contentHash: row["content_hash"],
      supersedesEvidenceId: row["supersedes_evidence_id"],
      metadata: JSON.parse(String(row["metadata_json"])),
    });
  }
  insert(evidence: Evidence, corroboratedBy: readonly string[]): void {
    const e = evidenceSchema.parse(evidence);
    this.#db.run(
      `INSERT INTO evidence (id, entity_type, entity_id, source_type, source_id, source_uri, claim, observed_at,
        confidence, produced_by_type, produced_by_id, content_hash, supersedes_evidence_id, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      e.id, e.entityType, e.entityId, e.sourceType, e.sourceId, e.sourceUri, e.claim, e.observedAt, e.confidence,
      e.producedByType, e.producedById, e.contentHash, e.supersedesEvidenceId, JSON.stringify(e.metadata),
    );
    for (const id of corroboratedBy) {
      this.#db.run("INSERT INTO evidence_links (evidence_id, corroborated_by_id) VALUES (?, ?)", e.id, id);
    }
  }
}

class SqliteAuditStore implements AuditStore {
  readonly #db: Database;
  constructor(db: Database) {
    this.#db = db;
  }
  insert(r: AuditRecord): void {
    this.#db.run(
      `INSERT INTO audit_records (id, recorded_at, actor_type, actor_id, action, entity_type, entity_id, correlation_id,
        event_seq, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (event_seq) DO NOTHING`,
      r.id, r.recordedAt, r.actorType, r.actorId, r.action, r.entityType, r.entityId, r.correlationId, r.eventSeq,
      JSON.stringify(r.details),
    );
  }
}

export class SqliteUnitOfWork implements UnitOfWork {
  readonly events: SqliteEventStore;
  readonly #db: Database;
  readonly #tx: Transaction;
  /** Called after a commit that appended events; wakes the consumers. */
  onEventsCommitted: () => void = () => {};

  constructor(db: Database, registry: EventRegistry) {
    this.#db = db;
    this.events = new SqliteEventStore(db, registry);
    this.#tx = {
      repositories: new SqliteRepositoryStore(db),
      settings: new SqliteSettingsStore(db),
      workflow: workflowStore(db),
      events: this.events,
      evidence: new SqliteEvidenceStore(db),
      audit: new SqliteAuditStore(db),
      ...createHelperStores(db),
      ...createClaudeStores(db),
      calendar: calendarStore(db),
    };
  }

  run<T>(work: (tx: Transaction) => T): T {
    const before = this.events.lastSeq();
    const result = this.#db.transaction(() => work(this.#tx));
    if (this.events.lastSeq() > before) this.onEventsCommitted();
    return result;
  }
}
