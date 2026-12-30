import { randomUUID } from "node:crypto";
import { type Approval, claudeModelSchema, runFailureCodeSchema, runMessageSchema } from "@command-center/contracts";
import {
  AppError, type ApprovalRecord, type ApprovalStore, type ClaudeProviderStore, type MessageStore, type QueueStore, type QuotaStore, type Run,
  type RunStore, type RunUsageStore, type Transaction,
} from "@command-center/core";
import type { Database, Row } from "./database.ts";

const runColumns = `id, repository_id, title, model, status, turns, pending_prompt, external_session_id, branch, worktree_path, base_commit, failure_code,
  failure_message, interruptions, cumulative_cost_micros, cumulative_input_tokens, cumulative_output_tokens, queued_at, started_at,
  finished_at, version, workspace_json`;

const nullableNumber = (value: unknown) => (value === null ? null : Number(value));
const nullableText = (value: unknown) => (value === null ? null : String(value));

function toRun(row: Row): Run {
  return {
    id: String(row["id"]),
    repositoryId: String(row["repository_id"]),
    title: String(row["title"]),
    model: claudeModelSchema.parse(row["model"]),
    status: row["status"] as Run["status"],
    turns: Number(row["turns"]),
    pendingPrompt: nullableText(row["pending_prompt"]),
    externalSessionId: nullableText(row["external_session_id"]),
    branch: nullableText(row["branch"]),
    worktreePath: nullableText(row["worktree_path"]),
    baseCommit: nullableText(row["base_commit"]),
    failureCode: row["failure_code"] === null ? null : runFailureCodeSchema.parse(row["failure_code"]),
    failureMessage: nullableText(row["failure_message"]),
    interruptions: Number(row["interruptions"]),
    cumulative: {
      costMicros: Number(row["cumulative_cost_micros"]), inputTokens: Number(row["cumulative_input_tokens"]),
      outputTokens: Number(row["cumulative_output_tokens"]),
    },
    queuedAt: Number(row["queued_at"]),
    startedAt: nullableNumber(row["started_at"]),
    finishedAt: nullableNumber(row["finished_at"]),
    version: Number(row["version"]),
    workspace: row["workspace_json"] === null ? null : (JSON.parse(String(row["workspace_json"])) as Run["workspace"]),
  };
}

function runStore(db: Database): RunStore {
  const dropContent = (id: string) => {
    db.run("DELETE FROM agent_messages WHERE run_id = ?", id);
    db.run("UPDATE approvals SET action_params_json = '{}', description = '', resources_json = '[]' WHERE run_id = ?", id);
    db.run("DELETE FROM run_plans WHERE run_id = ?", id);
  };
  return {
    delete(id, now) {
      dropContent(id);
      db.run(
        `UPDATE agent_runs SET title = '', pending_prompt = NULL, failure_message = NULL, worktree_path = NULL, branch = NULL, base_commit = NULL,
           deleted_at = ?, version = version + 1 WHERE id = ?`, now, id,
      );
    },
    insert(r) {
      db.run(
        `INSERT INTO agent_runs (${runColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        r.id, r.repositoryId, r.title, r.model, r.status, r.turns, r.pendingPrompt, r.externalSessionId, r.branch, r.worktreePath, r.baseCommit,
        r.failureCode, r.failureMessage, r.interruptions, r.cumulative.costMicros, r.cumulative.inputTokens, r.cumulative.outputTokens,
        r.queuedAt, r.startedAt, r.finishedAt, r.version, r.workspace && JSON.stringify(r.workspace),
      );
    },
    update(r) {
      const { changes } = db.run(
        `UPDATE agent_runs SET model = ?, title = ?, status = ?, turns = ?, pending_prompt = ?, external_session_id = ?, branch = ?, worktree_path = ?,
           base_commit = ?, failure_code = ?, failure_message = ?, interruptions = ?, cumulative_cost_micros = ?,
           cumulative_input_tokens = ?, cumulative_output_tokens = ?, queued_at = ?, started_at = ?, finished_at = ?, version = ?, workspace_json = ?
         WHERE id = ? AND version = ?`,
        r.model, r.title, r.status, r.turns, r.pendingPrompt, r.externalSessionId, r.branch, r.worktreePath, r.baseCommit, r.failureCode, r.failureMessage,
        r.interruptions, r.cumulative.costMicros, r.cumulative.inputTokens, r.cumulative.outputTokens, r.queuedAt, r.startedAt, r.finishedAt,
        r.version, r.workspace && JSON.stringify(r.workspace), r.id, r.version - 1,
      );
      if (changes === 0) throw new AppError("CONFLICT", "Run was changed in the meantime", { id: r.id });
    },
    get(id) {
      const row = db.get(`SELECT ${runColumns} FROM agent_runs WHERE id = ? AND deleted_at IS NULL`, id);
      return row ? toRun(row) : null;
    },
    listRecent(finishedLimit) {
      const columns = runColumns.replace("pending_prompt", "NULL AS pending_prompt"); // the list never needs the prompts
      const open = db.all(
        `SELECT ${columns} FROM agent_runs WHERE status IN ('queued', 'starting', 'running', 'awaiting_approval')
         ORDER BY status = 'queued', status = 'queued' AND external_session_id IS NULL, queued_at, rowid`,
      );
      const finished = db.all(
        `SELECT ${columns} FROM agent_runs WHERE status NOT IN ('queued', 'starting', 'running', 'awaiting_approval') AND deleted_at IS NULL
         ORDER BY coalesce(finished_at, queued_at) DESC, rowid DESC LIMIT ?`, finishedLimit,
      );
      return [...open, ...finished].map(toRun);
    },
    // Work under way is finished before new work starts, so fewer unmerged copies wait side by side.
    nextQueued(except) {
      const row = db.get(`SELECT ${runColumns} FROM agent_runs WHERE status = 'queued' AND id NOT IN (SELECT value FROM json_each(?))
         ORDER BY external_session_id IS NULL, queued_at, rowid LIMIT 1`, JSON.stringify(except));
      return row ? toRun(row) : null;
    },
    finishedWithWorktree: () =>
      db.all(`SELECT ${runColumns} FROM agent_runs WHERE worktree_path IS NOT NULL AND status IN ('completed', 'failed', 'cancelled')`).map(toRun),
    purgeTranscripts(cutoff) {
      // The note left behind is the only system message, so a purged run is not picked again.
      const ids = db.all(
        `SELECT id FROM agent_runs r WHERE status IN ('completed', 'failed', 'cancelled', 'interrupted') AND finished_at < ?
           AND EXISTS (SELECT 1 FROM agent_messages m WHERE m.run_id = r.id AND m.kind <> 'system')`, cutoff,
      ).map((r) => String(r["id"]));
      for (const id of ids) dropContent(id);
      return ids;
    },
    activeIds: () => db.all("SELECT id FROM agent_runs WHERE status IN ('starting', 'running', 'awaiting_approval')").map((r) => String(r["id"])),
    promptOf: (id) => nullableText(db.get("SELECT pending_prompt FROM agent_runs WHERE id = ?", id)?.["pending_prompt"] ?? null),
  };
}

function messageStore(db: Database): MessageStore {
  return {
    append(runId, turn, m, id, now) {
      const position = Number(db.get("SELECT coalesce(max(position), 0) + 1 AS p FROM agent_messages WHERE run_id = ?", runId)!["p"]);
      db.run(
        `INSERT INTO agent_messages (id, run_id, position, turn, kind, text, tool_name, tool_use_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, runId, position, turn, m.kind, m.text, m.toolName, m.toolUseId, m.status, now,
      );
      return { ...m, position, turn, createdAt: now };
    },
    list(runId, limit, kind) {
      const rows = db.all(
        `SELECT position, turn, kind, text, tool_name, tool_use_id, status, created_at FROM agent_messages WHERE run_id = ? AND kind = coalesce(?, kind)
         ORDER BY position DESC LIMIT ?`, runId, kind ?? null, limit,
      ).reverse();
      const total = Number(db.get("SELECT count(*) AS n FROM agent_messages WHERE run_id = ? AND kind = coalesce(?, kind)", runId, kind ?? null)!["n"]);
      return {
        omitted: Math.max(0, total - rows.length),
        messages: rows.map((r) =>
          runMessageSchema.parse({
            position: r["position"], turn: r["turn"], kind: r["kind"], text: r["text"], toolName: r["tool_name"], toolUseId: r["tool_use_id"],
            status: r["status"], createdAt: r["created_at"],
          }),
        ),
      };
    },
    order(runId) {
      const row = db.get("SELECT text FROM agent_messages WHERE run_id = ? AND kind = 'user' ORDER BY position LIMIT 1", runId);
      return row ? String(row["text"]) : null;
    },
  };
}

function toApproval(r: Row): ApprovalRecord {
  const view: Approval & { actionParamsJson: string; actionHash: string } = {
    id: String(r["id"]), runId: String(r["run_id"]), toolName: String(r["tool_name"]), description: String(r["description"]),
    inputPreview: String(r["action_params_json"]).slice(0, 100_000), risk: r["risk"] as Approval["risk"],
    resources: JSON.parse(String(r["resources_json"])) as string[], requestedAt: Number(r["requested_at"]), expiresAt: Number(r["expires_at"]),
    status: r["status"] as Approval["status"], decidedAt: nullableNumber(r["decided_at"]), actionParamsJson: String(r["action_params_json"]),
    actionHash: String(r["action_hash"]),
  };
  return view;
}

function approvalStore(db: Database): ApprovalStore {
  return {
    insert(a) {
      db.run(
        `INSERT INTO approvals (id, run_id, tool_name, action_params_json, action_hash, description, risk, resources_json, requested_at,
           expires_at, status, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        a.id, a.runId, a.toolName, a.actionParamsJson, a.actionHash, a.description, a.risk, JSON.stringify(a.resources), a.requestedAt,
        a.expiresAt, a.status, a.decidedAt,
      );
    },
    get(id) {
      const row = db.get("SELECT * FROM approvals WHERE id = ?", id);
      return row ? toApproval(row) : null;
    },
    setStatus(id, status, decidedAt) {
      db.run("UPDATE approvals SET status = ?, decided_at = ? WHERE id = ?", status, decidedAt, id);
    },
    pending: () => db.all("SELECT * FROM approvals WHERE status = 'pending' ORDER BY requested_at, rowid").map(toApproval),
    ofRun: (runId) => db.all("SELECT * FROM approvals WHERE run_id = ? ORDER BY requested_at, rowid", runId).map(toApproval),
    pendingCount: (runId) => Number(db.get("SELECT count(*) AS n FROM approvals WHERE run_id = ? AND status = 'pending'", runId)!["n"]),
  };
}

function queueStore(db: Database): QueueStore {
  return {
    get() {
      const r = db.get("SELECT paused_until, limit_type FROM claude_queue_state WHERE id = 1")!;
      return { pausedUntil: nullableNumber(r["paused_until"]), limitType: nullableText(r["limit_type"]) };
    },
    set(state, now) {
      db.run("UPDATE claude_queue_state SET paused_until = ?, limit_type = ?, updated_at = ? WHERE id = 1", state.pausedUntil, state.limitType, now);
    },
  };
}

function quotaStore(db: Database): QuotaStore {
  const providerId = () => {
    const r = db.get("SELECT id FROM agent_providers WHERE type = 'claude_code'");
    if (r) return String(r["id"]);
    const id = randomUUID();
    ensureProvider(db, id);
    return id;
  };
  const window = (percent: unknown, resets: unknown) => (percent === null ? null : { percent: Number(percent), resetsAt: nullableNumber(resets) });
  return {
    insert(id, q) {
      db.run(
        `INSERT INTO quota_snapshots (id, provider_id, measured_at, subscription_type, five_hour_percent, five_hour_resets_at,
           seven_day_percent, seven_day_resets_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id, providerId(), q.measuredAt, q.subscriptionType, q.fiveHour?.percent ?? null, q.fiveHour?.resetsAt ?? null,
        q.sevenDay?.percent ?? null, q.sevenDay?.resetsAt ?? null,
      );
      db.run("DELETE FROM quota_snapshots WHERE measured_at < ?", q.measuredAt - 30 * 86_400_000); // a reading every two minutes adds up
    },
    latest() {
      const r = db.get("SELECT * FROM quota_snapshots WHERE five_hour_percent IS NOT NULL OR seven_day_percent IS NOT NULL ORDER BY measured_at DESC, rowid DESC LIMIT 1");
      if (!r) return null;
      return {
        measuredAt: Number(r["measured_at"]), subscriptionType: nullableText(r["subscription_type"]),
        fiveHour: window(r["five_hour_percent"], r["five_hour_resets_at"]), sevenDay: window(r["seven_day_percent"], r["seven_day_resets_at"]),
      };
    },
  };
}

function ensureProvider(db: Database, id: string): void {
  db.run(
    `INSERT OR IGNORE INTO agent_providers (id, type, display_name, connection_status, created_at, updated_at, version)
     VALUES (?, 'claude_code', 'Claude Code', 'unknown', ?, ?, 1)`,
    id, Date.now(), Date.now(),
  );
}

function runUsageStore(db: Database): RunUsageStore {
  return {
    insert(u) {
      const provider = db.get("SELECT id FROM agent_providers WHERE type = 'claude_code'");
      const providerId = provider ? String(provider["id"]) : randomUUID();
      if (!provider) ensureProvider(db, providerId);
      db.run(
        `INSERT INTO usage_records (id, provider_id, run_id, input_tokens, output_tokens, cached_input_tokens, cost_micros, currency,
           duration_ms, source, measured_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'USD', ?, 'provider_reported', ?)`,
        u.id, providerId, u.runId, u.inputTokens, u.outputTokens, u.cachedInputTokens, u.costMicros, u.durationMs, u.measuredAt,
      );
    },
    ofRun(runId) {
      const r = db.get(
        `SELECT coalesce(sum(input_tokens), 0) AS i, coalesce(sum(output_tokens), 0) AS o, coalesce(sum(cost_micros), 0) AS c,
           coalesce(sum(duration_ms), 0) AS d FROM usage_records WHERE run_id = ?`,
        runId,
      )!;
      return { inputTokens: Number(r["i"]), outputTokens: Number(r["o"]), costMicros: Number(r["c"]), durationMs: Number(r["d"]) };
    },
    summary(time) {
      return db.all(
        `SELECT coalesce(json_extract(r.workspace_json, '$.project'), p.name) AS project, r.model AS model, count(*) AS n,
           coalesce(sum(u.input_tokens), 0) AS i, coalesce(sum(u.output_tokens), 0) AS o, coalesce(sum(u.duration_ms), 0) AS d
         FROM usage_records u JOIN agent_runs r ON r.id = u.run_id JOIN repositories p ON p.id = r.repository_id
         WHERE u.measured_at >= ? GROUP BY 1, 2 ORDER BY sum(u.input_tokens + u.output_tokens) DESC`, time,
      ).map((r) => ({ project: String(r["project"]), model: r["model"] as "sonnet", turns: Number(r["n"]), inputTokens: Number(r["i"]), outputTokens: Number(r["o"]), workMs: Number(r["d"]) }));
    },
    daily(time) {
      return db.all(
        `SELECT date(measured_at / 1000, 'unixepoch', 'localtime') AS day, sum(input_tokens + output_tokens) AS t FROM usage_records
         WHERE run_id IS NOT NULL AND measured_at >= ? GROUP BY 1 ORDER BY 1`, time,
      ).map((r) => ({ day: String(r["day"]), tokens: Number(r["t"]) }));
    },
    since(time) {
      const r = db.get(
        `SELECT count(*) AS n, coalesce(sum(input_tokens), 0) AS i, coalesce(sum(output_tokens), 0) AS o FROM usage_records
         WHERE run_id IS NOT NULL AND measured_at >= ?`, time,
      )!;
      return { turns: Number(r["n"]), inputTokens: Number(r["i"]), outputTokens: Number(r["o"]) };
    },
  };
}

function claudeProviderStore(db: Database): ClaudeProviderStore {
  return {
    get() {
      const r = db.get("SELECT * FROM agent_providers WHERE type = 'claude_code'");
      if (!r) return null;
      const config = JSON.parse(String(r["configuration_json"])) as { subscriptionType?: string | null };
      return {
        id: String(r["id"]), version: Number(r["version"]), status: r["connection_status"] as "connected", reason: nullableText(r["status_reason"]) as null,
        subscriptionType: config.subscriptionType ?? null, detectedVersion: nullableText(r["detected_version"]), checkedAt: Number(r["updated_at"]),
      };
    },
    save(p, now) {
      db.run(
        `INSERT INTO agent_providers (id, type, display_name, connection_status, status_reason, detected_version, configuration_json,
           created_at, updated_at, version) VALUES (?, 'claude_code', 'Claude Code', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET connection_status = excluded.connection_status, status_reason = excluded.status_reason,
           detected_version = excluded.detected_version, configuration_json = excluded.configuration_json,
           updated_at = excluded.updated_at, version = excluded.version`,
        p.id, p.status, p.reason, p.detectedVersion, JSON.stringify({ subscriptionType: p.subscriptionType }), now, now, p.version,
      );
    },
  };
}

function runPlanStore(db: Database): Transaction["runPlans"] {
  return {
    get(runId) {
      const row = db.get("SELECT plan_json FROM run_plans WHERE run_id = ?", runId);
      return row ? JSON.parse(String(row["plan_json"])) : null;
    },
    put: (runId, plan) => void db.run("INSERT INTO run_plans (run_id, plan_json) VALUES (?, ?) ON CONFLICT (run_id) DO UPDATE SET plan_json = excluded.plan_json", runId, JSON.stringify(plan)),
    startedBy: (runId) => db.all("SELECT run_id FROM run_plans WHERE json_extract(plan_json, '$.parent') = ? ORDER BY rowid", runId).map((r) => String(r["run_id"])),
    guesses() {
      const count = (kind: string) => {
        const row = db.get(`SELECT count(*) AS total, coalesce(sum(json_extract(plan_json, '$.guess.accepted')), 0) AS accepted FROM run_plans WHERE json_extract(plan_json, '$.guess.kind') = ?`, kind);
        return { accepted: Number(row?.["accepted"] ?? 0), total: Number(row?.["total"] ?? 0) };
      };
      return { task: count("task"), choose: count("choose") };
    },
  };
}

export function createClaudeStores(
  db: Database,
): Pick<Transaction, "runPlans" | "runs" | "messages" | "approvals" | "queue" | "quota" | "runUsage" | "claudeProvider"> {
  return {
    runPlans: runPlanStore(db), runs: runStore(db), messages: messageStore(db), approvals: approvalStore(db), queue: queueStore(db), quota: quotaStore(db),
    runUsage: runUsageStore(db), claudeProvider: claudeProviderStore(db),
  };
}
