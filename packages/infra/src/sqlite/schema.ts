export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * Append only: never edit a released migration, its checksum is verified on every start.
 *
 * `project_id` has no foreign key yet. SQLite rejects every insert into a table that references
 * a missing table, and `projects` arrives after the MVP; the migration that adds it rebuilds these tables.
 */
export const migrations: readonly Migration[] = [
  {
    version: 1,
    name: "runtime_foundation",
    sql: `
CREATE TABLE application_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE repositories (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'local_git')),
  name TEXT NOT NULL,
  local_path TEXT UNIQUE,
  remote_url TEXT,
  external_id TEXT,
  default_branch TEXT,
  last_indexed_at INTEGER,
  last_commit_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  disconnected_at INTEGER,
  version INTEGER NOT NULL CHECK (version > 0),
  CHECK (provider <> 'local_git' OR local_path IS NOT NULL)
) STRICT;

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  event_version INTEGER NOT NULL,
  occurred_at INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('user', 'system', 'agent', 'integration')),
  source_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  entity_version INTEGER NOT NULL,
  project_id TEXT,
  correlation_id TEXT NOT NULL,
  causation_id TEXT,
  execution_id TEXT,
  idempotency_key TEXT UNIQUE,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  UNIQUE (entity_type, entity_id, entity_version)
) STRICT;
CREATE INDEX idx_events_type_seq ON events(event_type, seq);
CREATE INDEX idx_events_project_seq ON events(project_id, seq);
CREATE INDEX idx_events_correlation ON events(correlation_id);
CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events are immutable'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events are immutable'); END;

CREATE TABLE evidence (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL
    CHECK (entity_type IN ('project', 'repository', 'task', 'mission', 'mission_task', 'agent_run', 'decision')),
  entity_id TEXT NOT NULL,
  source_type TEXT NOT NULL
    CHECK (source_type IN ('git', 'github', 'test', 'ci', 'agent', 'calendar', 'document', 'user')),
  source_id TEXT,
  source_uri TEXT,
  claim TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('verified', 'corroborated', 'reported', 'inferred')),
  produced_by_type TEXT NOT NULL CHECK (produced_by_type IN ('agent_run', 'consumer', 'user', 'integration')),
  produced_by_id TEXT NOT NULL,
  content_hash TEXT,
  supersedes_evidence_id TEXT REFERENCES evidence(id),
  metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json))
) STRICT;
CREATE INDEX idx_evidence_entity ON evidence(entity_type, entity_id, observed_at);
CREATE TRIGGER evidence_no_update BEFORE UPDATE ON evidence BEGIN SELECT RAISE(ABORT, 'evidence is append-only'); END;
CREATE TRIGGER evidence_no_delete BEFORE DELETE ON evidence BEGIN SELECT RAISE(ABORT, 'evidence is append-only'); END;

CREATE TABLE evidence_links (
  evidence_id TEXT NOT NULL REFERENCES evidence(id),
  corroborated_by_id TEXT NOT NULL REFERENCES evidence(id),
  PRIMARY KEY (evidence_id, corroborated_by_id),
  CHECK (evidence_id <> corroborated_by_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE event_evidence (
  event_seq INTEGER NOT NULL REFERENCES events(seq),
  evidence_id TEXT NOT NULL REFERENCES evidence(id),
  PRIMARY KEY (event_seq, evidence_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE consumer_checkpoints (
  consumer TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL
) STRICT;

-- Open failures only: a row disappears when its event is finally processed.
CREATE TABLE consumer_failures (
  consumer TEXT PRIMARY KEY REFERENCES consumer_checkpoints(consumer),
  seq INTEGER NOT NULL REFERENCES events(seq),
  attempts INTEGER NOT NULL,
  last_error TEXT NOT NULL,
  next_retry_at INTEGER -- NULL = stuck
) STRICT;

CREATE TABLE audit_records (
  id TEXT PRIMARY KEY,
  recorded_at INTEGER NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'system', 'agent', 'integration')),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  correlation_id TEXT,
  event_seq INTEGER UNIQUE REFERENCES events(seq),
  details_json TEXT NOT NULL CHECK (json_valid(details_json))
) STRICT;
CREATE INDEX idx_audit_recorded ON audit_records(recorded_at);

CREATE TABLE runtime_instances (
  id TEXT PRIMARY KEY,
  pid INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  stopped_at INTEGER -- NULL after the instance is gone = unclean shutdown
) STRICT;

CREATE TABLE child_processes (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL REFERENCES runtime_instances(id),
  label TEXT NOT NULL,
  pid INTEGER NOT NULL, -- leader of its own process group, so also the pgid
  spawned_at INTEGER NOT NULL,
  process_started_at INTEGER, -- as reported by the OS, one-second resolution
  ended_at INTEGER,
  outcome TEXT CHECK (outcome IN ('exited', 'reaped', 'gone'))
) STRICT;
CREATE INDEX idx_child_processes_open ON child_processes(ended_at) WHERE ended_at IS NULL;
`,
  },
  {
    version: 2,
    name: "helper_jobs",
    sql: `
CREATE TABLE agent_providers (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL UNIQUE CHECK (type IN ('claude_code', 'ollama')),
  display_name TEXT NOT NULL,
  connection_status TEXT NOT NULL CHECK (connection_status IN ('connected', 'disconnected', 'degraded', 'unknown')),
  status_reason TEXT,
  detected_version TEXT,
  pinned_version TEXT,
  configuration_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(configuration_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0)
) STRICT;

CREATE TABLE agent_models (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES agent_providers(id),
  model_id TEXT NOT NULL,
  display_name TEXT,
  context_window INTEGER,
  capabilities_json TEXT NOT NULL CHECK (json_valid(capabilities_json)),
  availability TEXT NOT NULL CHECK (availability IN ('available', 'unavailable', 'unknown')),
  UNIQUE (provider_id, model_id)
) STRICT;

CREATE TABLE ollama_jobs (
  id TEXT PRIMARY KEY,
  task TEXT NOT NULL CHECK (task IN ('summarize_context', 'classify', 'summarize_run')),
  title TEXT NOT NULL,
  repository_id TEXT REFERENCES repositories(id),
  input_text TEXT NOT NULL,
  input_chars INTEGER NOT NULL,
  facts_json TEXT NOT NULL CHECK (json_valid(facts_json)), -- extracted by code
  status TEXT NOT NULL
    CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled', 'skipped', 'awaiting_claude')),
  attempts INTEGER NOT NULL,
  interruptions INTEGER NOT NULL,
  prompt_version INTEGER NOT NULL,
  input_shortened INTEGER NOT NULL CHECK (input_shortened IN (0, 1)),
  result_json TEXT CHECK (json_valid(result_json)), -- described by the model
  failure_code TEXT
    CHECK (failure_code IN ('INVALID_OUTPUT', 'PROVIDER_UNAVAILABLE', 'EXECUTION_FAILED', 'TIMEOUT', 'INTERRUPTED')),
  failure_message TEXT,
  queued_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  version INTEGER NOT NULL CHECK (version > 0),
  CHECK ((status = 'completed') = (result_json IS NOT NULL)),
  CHECK ((status = 'failed') = (failure_code IS NOT NULL))
) STRICT;
CREATE INDEX idx_ollama_jobs_status ON ollama_jobs(status, queued_at);
CREATE INDEX idx_ollama_jobs_finished ON ollama_jobs(finished_at);
-- The second lock behind the worker: never two generations at once.
CREATE UNIQUE INDEX idx_ollama_jobs_one_running ON ollama_jobs(status) WHERE status = 'running';

CREATE TABLE routing_decisions (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL, -- 1 = first decision, the highest one is in force
  job_id TEXT NOT NULL REFERENCES ollama_jobs(id),
  task TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('claude_code', 'ollama')),
  rule TEXT NOT NULL,
  decided_by TEXT NOT NULL CHECK (decided_by IN ('rule', 'user')),
  created_at INTEGER NOT NULL,
  UNIQUE (job_id, position)
) STRICT;

CREATE TABLE escalation_proposals (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES ollama_jobs(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'dismissed')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER
) STRICT;
CREATE UNIQUE INDEX idx_escalation_one_pending ON escalation_proposals(job_id) WHERE status = 'pending';

CREATE TABLE usage_records (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES agent_providers(id),
  model_id TEXT REFERENCES agent_models(id),
  run_id TEXT, -- agent_runs arrive in Stage 4
  job_id TEXT REFERENCES ollama_jobs(id),
  input_tokens INTEGER,
  output_tokens INTEGER,
  cached_input_tokens INTEGER,
  cost_micros INTEGER,
  currency TEXT,
  duration_ms INTEGER,
  source TEXT NOT NULL CHECK (source IN ('provider_reported', 'local_runtime', 'estimated', 'unavailable')),
  measured_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_usage_job ON usage_records(job_id);

CREATE TABLE savings_ledger (
  job_id TEXT PRIMARY KEY REFERENCES ollama_jobs(id),
  local_input_tokens INTEGER NOT NULL,
  local_output_tokens INTEGER NOT NULL,
  local_source TEXT NOT NULL DEFAULT 'local_runtime' CHECK (local_source = 'local_runtime'),
  avoided_claude_tokens INTEGER NOT NULL CHECK (avoided_claude_tokens >= 0),
  avoided_source TEXT NOT NULL DEFAULT 'estimated' CHECK (avoided_source = 'estimated'),
  created_at INTEGER NOT NULL
) STRICT;
`,
  },
  {
    version: 3,
    name: "job_content_retention",
    sql: "ALTER TABLE ollama_jobs ADD COLUMN content_purged_at INTEGER;",
  },
  {
    version: 4,
    name: "claude_runs",
    sql: `
CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  title TEXT NOT NULL,
  model TEXT NOT NULL CHECK (model IN ('haiku', 'sonnet', 'opus')),
  status TEXT NOT NULL
    CHECK (status IN ('queued', 'starting', 'running', 'awaiting_approval', 'completed', 'failed', 'interrupted', 'cancelled')),
  turns INTEGER NOT NULL,
  pending_prompt TEXT, -- prompt of the turn that waits to be sent
  external_session_id TEXT,
  branch TEXT,
  worktree_path TEXT,
  base_commit TEXT,
  failure_code TEXT CHECK (failure_code IN ('SUBSCRIPTION_REQUIRED', 'AUTHENTICATION_REQUIRED', 'PROVIDER_UNAVAILABLE',
    'WORKTREE_FAILED', 'EXECUTION_FAILED', 'MAX_TURNS', 'INTERRUPTED')),
  failure_message TEXT,
  interruptions INTEGER NOT NULL DEFAULT 0,
  cumulative_cost_micros INTEGER NOT NULL DEFAULT 0, -- Claude Code reports the cost of the whole session, so a turn is a difference
  cumulative_input_tokens INTEGER NOT NULL DEFAULT 0,
  cumulative_output_tokens INTEGER NOT NULL DEFAULT 0,
  queued_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  version INTEGER NOT NULL CHECK (version > 0),
  CHECK ((status = 'failed') = (failure_code IS NOT NULL))
) STRICT;
CREATE INDEX idx_agent_runs_status ON agent_runs(status, queued_at);
-- The second lock behind the worker: never two Claude processes at once (ADR-024).
CREATE UNIQUE INDEX idx_agent_runs_one_active ON agent_runs((1)) WHERE status IN ('starting', 'running', 'awaiting_approval');

CREATE TABLE agent_messages (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id),
  position INTEGER NOT NULL,
  turn INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user', 'assistant', 'tool_call', 'tool_result', 'system')),
  text TEXT NOT NULL,
  tool_name TEXT,
  tool_use_id TEXT,
  status TEXT CHECK (status IN ('ok', 'error', 'denied')),
  created_at INTEGER NOT NULL,
  UNIQUE (run_id, position)
) STRICT;

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id),
  tool_name TEXT NOT NULL,
  action_params_json TEXT NOT NULL CHECK (json_valid(action_params_json)),
  action_hash TEXT NOT NULL,
  description TEXT NOT NULL,
  risk TEXT NOT NULL CHECK (risk IN ('low', 'medium', 'high', 'critical')),
  resources_json TEXT NOT NULL CHECK (json_valid(resources_json)),
  requested_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'cancelled')),
  decided_at INTEGER
) STRICT;
CREATE INDEX idx_approvals_status ON approvals(status, requested_at);
CREATE INDEX idx_approvals_run ON approvals(run_id);

CREATE TABLE claude_queue_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  paused_until INTEGER,
  limit_type TEXT,
  updated_at INTEGER NOT NULL
) STRICT;
INSERT INTO claude_queue_state (id, paused_until, limit_type, updated_at) VALUES (1, NULL, NULL, 0);

CREATE TABLE quota_snapshots (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES agent_providers(id),
  measured_at INTEGER NOT NULL,
  subscription_type TEXT,
  five_hour_percent REAL,
  five_hour_resets_at INTEGER,
  seven_day_percent REAL,
  seven_day_resets_at INTEGER
) STRICT;
CREATE INDEX idx_quota_measured ON quota_snapshots(measured_at);
`,
  },
  {
    version: 5,
    name: "run_helpers",
    sql: `
CREATE TABLE run_helpers (
  job_id TEXT PRIMARY KEY REFERENCES ollama_jobs(id),
  run_id TEXT NOT NULL REFERENCES agent_runs(id),
  purpose TEXT NOT NULL CHECK (purpose IN ('classify', 'summary')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_run_helpers_run ON run_helpers(run_id, created_at);
`,
  },
  {
    version: 6,
    name: "run_helpers_context",
    sql: `
CREATE TABLE run_helpers_new (
  job_id TEXT PRIMARY KEY REFERENCES ollama_jobs(id),
  run_id TEXT NOT NULL REFERENCES agent_runs(id),
  purpose TEXT NOT NULL CHECK (purpose IN ('classify', 'summary', 'context')),
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO run_helpers_new SELECT job_id, run_id, purpose, created_at FROM run_helpers;
DROP TABLE run_helpers;
ALTER TABLE run_helpers_new RENAME TO run_helpers;
CREATE INDEX idx_run_helpers_run ON run_helpers(run_id, created_at);
`,
  },
  {
    version: 7,
    name: "missions",
    sql: `
CREATE TABLE missions (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, project TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE mission_runs (
  mission_id TEXT NOT NULL REFERENCES missions(id),
  run_id TEXT NOT NULL UNIQUE REFERENCES agent_runs(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (mission_id, position)
) STRICT;
`,
  },
  {
    version: 8,
    name: "planner",
    sql: `
CREATE TABLE schedule_blocks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL CHECK (category IN ('private', 'work')),
  start_at INTEGER NOT NULL, end_at INTEGER NOT NULL, tz TEXT NOT NULL,
  google_calendar_id TEXT, google_event_id TEXT, google_etag TEXT, conflict_json TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_schedule_blocks_start ON schedule_blocks(start_at);
CREATE TABLE calendar_sources (
  id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL, category TEXT NOT NULL,
  selected INTEGER NOT NULL, writable INTEGER NOT NULL, sync_token TEXT, synced_at INTEGER
) STRICT;
CREATE TABLE calendar_events (
  calendar_id TEXT NOT NULL REFERENCES calendar_sources(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL, title TEXT NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
  start_date TEXT, end_date TEXT, etag TEXT NOT NULL, block_id TEXT,
  PRIMARY KEY (calendar_id, event_id)
) STRICT;
CREATE INDEX idx_calendar_events_start ON calendar_events(start_at);
`,
  },
  {
    version: 9,
    name: "run_plans",
    sql: `
CREATE TABLE run_plans (run_id TEXT PRIMARY KEY REFERENCES agent_runs(id), plan_json TEXT NOT NULL) STRICT;
`,
  },
  {
    version: 10,
    name: "run_workspace",
    sql: `
ALTER TABLE agent_runs ADD COLUMN workspace_json TEXT;
`,
  },
  {
    version: 11,
    name: "model_calls",
    sql: `
CREATE TABLE model_calls (
  id TEXT PRIMARY KEY, model TEXT NOT NULL, purpose TEXT NOT NULL, at INTEGER NOT NULL,
  load_ms INTEGER NOT NULL, prompt_ms INTEGER NOT NULL, eval_ms INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, format_ok INTEGER NOT NULL, error TEXT
) STRICT;
CREATE INDEX idx_model_calls_at ON model_calls(at);
`,
  },
  {
    version: 12,
    name: "workflow",
    // The check commands were a setting before; they become the first version of the check stage. The old row stays and is no longer read.
    sql: `
CREATE TABLE workflow_versions (
  version INTEGER PRIMARY KEY AUTOINCREMENT, saved_at INTEGER NOT NULL, note TEXT NOT NULL, config_json TEXT NOT NULL
) STRICT;
INSERT INTO workflow_versions (saved_at, note, config_json)
SELECT updated_at, 'Polecenia sprawdzające przeniesione z Ustawień',
  json_object('common', json_object('check', json_object('commands', json(value_json))), 'projects', json_object())
FROM application_settings WHERE key = 'checkCommands' AND value_json <> '{}';
`,
  },
  {
    version: 13,
    name: "owner_delete",
    // The rows stay, emptied and hidden: usage records and the reports built on them point at them.
    sql: `
ALTER TABLE agent_runs ADD COLUMN deleted_at INTEGER;
ALTER TABLE ollama_jobs ADD COLUMN deleted_at INTEGER;
`,
  },
  {
    version: 14,
    name: "reminders",
    sql: `
ALTER TABLE schedule_blocks ADD COLUMN reminder INTEGER NOT NULL DEFAULT 0;
ALTER TABLE schedule_blocks ADD COLUMN done_at INTEGER;
ALTER TABLE schedule_blocks ADD COLUMN notified_at INTEGER;
`,
  },
  {
    version: 15,
    name: "parallel_runs",
    // Several tasks work at once (ADR-109). The worker keeps their number, and the instance lock keeps the worker the only one.
    sql: "DROP INDEX idx_agent_runs_one_active;",
  },
];
