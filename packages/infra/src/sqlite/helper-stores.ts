import {
  type Escalation, escalationSchema, type ExtractedFacts, extractedFactsSchema, helperResultSchema, type RoutingDecision, routingDecisionSchema,
} from "@command-center/contracts";
import {
  AppError, type EscalationStore, type Job, type JobStore, type ProviderStore, type RoutingStore, type ModelCallStore, type Transaction,
  type UsageStore,
} from "@command-center/core";
import type { Database, Row } from "./database.ts";

/** Everything but the input, which can be a million characters long. */
const jobColumns = `id, task, title, repository_id, input_chars, facts_json, status, attempts, interruptions, prompt_version,
  input_shortened, result_json, failure_code, failure_message, queued_at, started_at, finished_at, content_purged_at, version`;

const noFacts: ExtractedFacts = { problems: [], omittedProblems: 0, exitCodes: [], changedFiles: null, omittedChangedFiles: 0 };

const nullableNumber = (value: unknown) => (value === null ? null : Number(value));

function toJob(row: Row): Job {
  return {
    id: String(row["id"]),
    task: row["task"] as Job["task"],
    title: String(row["title"]),
    repositoryId: row["repository_id"] === null ? null : String(row["repository_id"]),
    inputChars: Number(row["input_chars"]),
    facts: extractedFactsSchema.parse(JSON.parse(String(row["facts_json"]))),
    status: row["status"] as Job["status"],
    attempts: Number(row["attempts"]),
    interruptions: Number(row["interruptions"]),
    promptVersion: Number(row["prompt_version"]),
    inputShortened: row["input_shortened"] === 1,
    // A purged result is the JSON value `null`: a completed job must have some value in this column.
    result: row["result_json"] === null || row["result_json"] === "null" ? null : helperResultSchema.parse(JSON.parse(String(row["result_json"]))),
    failureCode: row["failure_code"] as Job["failureCode"],
    failureMessage: row["failure_message"] === null ? null : String(row["failure_message"]),
    queuedAt: Number(row["queued_at"]),
    startedAt: nullableNumber(row["started_at"]),
    finishedAt: nullableNumber(row["finished_at"]),
    contentPurgedAt: nullableNumber(row["content_purged_at"]),
    version: Number(row["version"]),
  };
}

function jobStore(db: Database): JobStore {
  const result = (job: Job) => (job.result === null ? null : JSON.stringify(helperResultSchema.parse(job.result)));
  return {
    insert(job, input) {
      db.run(
        `INSERT INTO ollama_jobs (${jobColumns}, input_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        job.id, job.task, job.title, job.repositoryId, job.inputChars, JSON.stringify(extractedFactsSchema.parse(job.facts)),
        job.status, job.attempts, job.interruptions, job.promptVersion, Number(job.inputShortened), result(job), job.failureCode,
        job.failureMessage, job.queuedAt, job.startedAt, job.finishedAt, job.contentPurgedAt, job.version, input,
      );
    },
    input: (id) => String(db.get("SELECT input_text FROM ollama_jobs WHERE id = ?", id)?.["input_text"] ?? ""),
    update(job) {
      const { changes } = db.run(
        `UPDATE ollama_jobs SET status = ?, attempts = ?, interruptions = ?, input_shortened = ?, result_json = ?, failure_code = ?,
           failure_message = ?, queued_at = ?, started_at = ?, finished_at = ?, version = ? WHERE id = ? AND version = ?`,
        job.status, job.attempts, job.interruptions, Number(job.inputShortened), result(job), job.failureCode, job.failureMessage,
        job.queuedAt, job.startedAt, job.finishedAt, job.version, job.id, job.version - 1,
      );
      if (changes === 0) throw new AppError("CONFLICT", "Job was changed in the meantime", { id: job.id });
    },
    setAttempts(id, attempts) {
      db.run("UPDATE ollama_jobs SET attempts = ? WHERE id = ?", attempts, id);
    },
    get(id) {
      const row = db.get(`SELECT ${jobColumns} FROM ollama_jobs WHERE id = ? AND deleted_at IS NULL`, id);
      return row ? toJob(row) : null;
    },
    listRecent(finishedLimit) {
      const open = db.all(`SELECT ${jobColumns} FROM ollama_jobs WHERE finished_at IS NULL ORDER BY status <> 'running', queued_at, rowid`);
      const finished = db.all(
        `SELECT ${jobColumns} FROM ollama_jobs WHERE finished_at IS NOT NULL AND deleted_at IS NULL ORDER BY finished_at DESC, rowid DESC LIMIT ?`, finishedLimit,
      );
      return [...open, ...finished].map(toJob);
    },
    // Ids made in the same millisecond are not ordered, rowid is.
    nextQueued() {
      const row = db.get(`SELECT ${jobColumns} FROM ollama_jobs WHERE status = 'queued' ORDER BY queued_at, rowid LIMIT 1`);
      return row ? toJob(row) : null;
    },
    expiredIds: (before) =>
      db.all("SELECT id FROM ollama_jobs WHERE queued_at < ? AND content_purged_at IS NULL AND status <> 'running'", before)
        .map((r) => String(r["id"])),
    purgeContent(id, now) {
      db.run(
        `UPDATE ollama_jobs SET title = '', input_text = '', facts_json = ?, failure_message = NULL, content_purged_at = ?,
           result_json = CASE WHEN result_json IS NULL THEN NULL ELSE 'null' END, version = version + 1 WHERE id = ?`,
        JSON.stringify(noFacts), now, id,
      );
    },
    hide: (id, now) => void db.run("UPDATE ollama_jobs SET deleted_at = ? WHERE id = ?", now, id),
    runningIds: () => db.all("SELECT id FROM ollama_jobs WHERE status = 'running'").map((r) => String(r["id"])),
  };
}

function routingStore(db: Database): RoutingStore {
  const history = (jobId: string): RoutingDecision[] =>
    db.all("SELECT provider, rule, decided_by, created_at FROM routing_decisions WHERE job_id = ? ORDER BY position", jobId).map((r) =>
      routingDecisionSchema.parse({ provider: r["provider"], rule: r["rule"], decidedBy: r["decided_by"], createdAt: r["created_at"] }),
    );
  return {
    insert(id, jobId, task, d) {
      db.run(
        `INSERT INTO routing_decisions (id, position, job_id, task, provider, rule, decided_by, created_at)
         VALUES (?, (SELECT count(*) + 1 FROM routing_decisions WHERE job_id = ?), ?, ?, ?, ?, ?, ?)`,
        id, jobId, jobId, task, d.provider, d.rule, d.decidedBy, d.createdAt,
      );
    },
    history,
    current(jobId) {
      const last = history(jobId).at(-1);
      if (!last) throw new Error(`Job ${jobId} has no routing decision`);
      return last;
    },
  };
}

function escalationStore(db: Database): EscalationStore {
  return {
    insert(jobId, e) {
      db.run(
        "INSERT INTO escalation_proposals (id, job_id, reason, status, created_at, decided_at) VALUES (?, ?, ?, ?, ?, ?)",
        e.id, jobId, e.reason, e.status, e.createdAt, e.decidedAt,
      );
    },
    ofJob(jobId): Escalation | null {
      const r = db.get("SELECT * FROM escalation_proposals WHERE job_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", jobId);
      if (!r) return null;
      return escalationSchema.parse({
        id: r["id"], reason: r["reason"], status: r["status"], createdAt: r["created_at"], decidedAt: r["decided_at"],
      });
    },
    dismiss(id, now) {
      db.run("UPDATE escalation_proposals SET status = 'dismissed', decided_at = ? WHERE id = ?", now, id);
    },
  };
}

function usageStore(db: Database): UsageStore {
  return {
    insert(u) {
      db.run(
        `INSERT INTO usage_records (id, provider_id, model_id, job_id, input_tokens, output_tokens, cached_input_tokens, duration_ms,
           source, measured_at)
         SELECT ?, p.id, m.id, ?, ?, ?, ?, ?, ?, ? FROM agent_providers p
         LEFT JOIN agent_models m ON m.provider_id = p.id AND m.model_id = ? WHERE p.type = 'ollama'`,
        u.id, u.jobId, u.inputTokens, u.outputTokens, u.cachedInputTokens, u.durationMs, u.source, u.measuredAt, u.model,
      );
    },
    ofJob(jobId) {
      const r = db.get("SELECT count(*) AS n, sum(input_tokens) AS i, sum(output_tokens) AS o FROM usage_records WHERE job_id = ?", jobId);
      if (!r || r["n"] === 0) return null;
      return { inputTokens: Number(r["i"]), outputTokens: Number(r["o"]), source: "local_runtime" };
    },
    modelOfJob(jobId) {
      const r = db.get(
        `SELECT m.model_id FROM usage_records u JOIN agent_models m ON m.id = u.model_id WHERE u.job_id = ?
         ORDER BY u.measured_at DESC, u.id DESC LIMIT 1`, jobId,
      );
      return r ? String(r["model_id"]) : null;
    },
  };
}

function modelCallStore(db: Database): ModelCallStore {
  return {
    insert(c) {
      db.run(
        `INSERT INTO model_calls (id, model, purpose, at, load_ms, prompt_ms, eval_ms, input_tokens, output_tokens, format_ok, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c.id, c.model, c.purpose, c.at, c.loadMs, c.promptMs, c.evalMs, c.inputTokens, c.outputTokens, c.formatOk ? 1 : 0, c.error,
      );
      db.run("DELETE FROM model_calls WHERE at < ?", c.at - 90 * 86_400_000);
    },
    stats(since) {
      const r = db.get(
        `SELECT count(*) AS n, coalesce(sum(format_ok = 0), 0) AS f, coalesce(sum(input_tokens), 0) AS i, coalesce(sum(output_tokens), 0) AS o,
           coalesce(sum(load_ms > 1000), 0) AS c, coalesce(avg(CASE WHEN load_ms > 1000 THEN load_ms END), 0) AS l,
           coalesce(avg(CASE WHEN error IS NULL THEN prompt_ms + eval_ms END), 0) AS a FROM model_calls WHERE at >= ?`, since,
      )!;
      return { calls: Number(r["n"]), failures: Number(r["f"]), inputTokens: Number(r["i"]), outputTokens: Number(r["o"]),
        coldStarts: Number(r["c"]), coldLoadMs: Math.round(Number(r["l"])), answerMs: Math.round(Number(r["a"])) };
    },
  };
}

function providerStore(db: Database): ProviderStore {
  return {
    getOllama() {
      const r = db.get("SELECT * FROM agent_providers WHERE type = 'ollama'");
      if (!r) return null;
      const text = (column: string) => (r[column] === null ? null : String(r[column]));
      return {
        id: String(r["id"]), version: Number(r["version"]), detectedVersion: text("detected_version"), reason: text("status_reason"),
        status: r["connection_status"] as "connected",
      };
    },
    save(p, testedVersion, now) {
      db.run(
        `INSERT INTO agent_providers (id, type, display_name, connection_status, status_reason, detected_version, pinned_version,
           created_at, updated_at, version) VALUES (?, 'ollama', 'Ollama', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET connection_status = excluded.connection_status, status_reason = excluded.status_reason,
           detected_version = excluded.detected_version, pinned_version = excluded.pinned_version, updated_at = excluded.updated_at,
           version = excluded.version`,
        p.id, p.status, p.reason, p.detectedVersion, testedVersion, now, now, p.version,
      );
    },
    saveModels(providerId, models, newId) {
      db.run("UPDATE agent_models SET availability = 'unavailable' WHERE provider_id = ?", providerId);
      for (const m of models) {
        db.run(
          `INSERT INTO agent_models (id, provider_id, model_id, context_window, capabilities_json, availability)
           VALUES (?, ?, ?, ?, ?, 'available')
           ON CONFLICT (provider_id, model_id) DO UPDATE SET context_window = excluded.context_window,
             capabilities_json = excluded.capabilities_json, availability = 'available'`,
          newId(), providerId, m.name, m.contextWindow, JSON.stringify(m.capabilities),
        );
      }
    },
  };
}

export function createHelperStores(
  db: Database,
): Pick<Transaction, "jobs" | "routing" | "escalations" | "usage" | "modelCalls" | "providers"> {
  return {
    jobs: jobStore(db), routing: routingStore(db), escalations: escalationStore(db), usage: usageStore(db), modelCalls: modelCallStore(db),
    providers: providerStore(db),
  };
}
