import type {
  Approval, ChangedFile, ClaudeProviderStatus, DomainEvent, Escalation, Evidence, HelperTask, JobDetail, JobSource, LocalModelStatus, NewDomainEvent, Repository,
  Integration, PushResult, RoutingDecision, RunDiff, RunMessage, ModelStats, Settings, PlanStep, GuessCounts, RunPlan, UsageRow, WorkflowConfig, WorkflowVersion
} from "@command-center/contracts";
import type { PolicyOutcome, Run, UsageTurn } from "./claude/run.ts";
import type { Job, LocalUsage } from "./helper/job.ts";
import type { ChatMessage } from "./helper/prompts.ts";

export interface Clock {
  now(): number;
}
export interface IdGenerator {
  next(): string;
}

export interface RepositoryStore {
  list(): Repository[];
  get(id: string): Repository | null;
  findByPath(localPath: string): Repository | null;
  insert(repository: Repository): void;
  /** Writes `repository` (already carrying version n + 1) if the stored version is still n. */
  update(repository: Repository): void;
}

export interface SettingsStore {
  get(): Settings;
  set<K extends keyof Settings>(key: K, value: Settings[K], now: number): void;
}

export interface EventStore {
  append(event: NewDomainEvent): DomainEvent;
}

export interface EvidenceStore {
  get(id: string): Evidence | null;
  insert(evidence: Evidence, corroboratedBy: readonly string[]): void;
}

export interface AuditRecord {
  id: string;
  recordedAt: number;
  actorType: "user" | "system" | "agent" | "integration";
  actorId: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  correlationId: string | null;
  /** Set when the record mirrors a domain event; unique, which makes the audit consumer idempotent. */
  eventSeq: number | null;
  details: Record<string, unknown>;
}
export interface AuditStore {
  insert(record: AuditRecord): void;
}

export interface JobStore {
  insert(job: Job, input: string): void;
  /** Read separately: inputs are up to a million characters long. */
  input(id: string): string;
  /** Same rule as `RepositoryStore.update`: the stored version must be one lower. */
  update(job: Job): void;
  setAttempts(id: string, attempts: number): void;
  get(id: string): Job | null;
  /** Unfinished jobs first, then the newest finished ones. */
  listRecent(finishedLimit: number): Job[];
  nextQueued(): Job | null;
  runningIds(): string[];
  /** Jobs queued before `before` that still have their content, except a running one. */
  expiredIds(before: number): string[];
  /** Deletes title, input, facts, result and failure message for good. */
  purgeContent(id: string, now: number): void;
  /** Takes a job the owner deleted out of every list and `get`; the row stays for the usage that points at it. */
  hide(id: string, now: number): void;
}

/** Append-only: an override is a new decision, and the latest one counts. */
export interface RoutingStore {
  insert(id: string, jobId: string, task: HelperTask, decision: RoutingDecision): void;
  current(jobId: string): RoutingDecision;
  history(jobId: string): RoutingDecision[];
}

export interface EscalationStore {
  insert(jobId: string, escalation: Escalation): void;
  /** The latest proposal of the job. */
  ofJob(jobId: string): Escalation | null;
  dismiss(id: string, now: number): void;
}

export interface UsageRecord extends LocalUsage {
  id: string;
  jobId: string;
  model: string;
  source: "local_runtime";
  measuredAt: number;
}
export interface UsageStore {
  insert(record: UsageRecord): void;
  ofJob(jobId: string): JobDetail["usage"];
  modelOfJob(jobId: string): string | null;
}

/** One answer (or failure) of the local model, for finding what is slow (ADR-065). */
export interface ModelCall {
  id: string; model: string; purpose: string; at: number; loadMs: number; promptMs: number; evalMs: number;
  inputTokens: number; outputTokens: number; formatOk: boolean; error: string | null;
}
export interface ModelCallStore {
  insert(call: ModelCall): void;
  stats(since: number): ModelStats;
}

export interface StoredProvider {
  id: string;
  version: number;
  status: LocalModelStatus["status"];
  detectedVersion: string | null;
  reason: string | null;
}
export interface ModelInfo {
  name: string;
  contextWindow: number | null;
  capabilities: string[];
}
export interface ProviderStore {
  getOllama(): StoredProvider | null;
  save(provider: StoredProvider, testedVersion: string, now: number): void;
  /** Models that are no longer listed become unavailable; usage records still point at them. */
  saveModels(providerId: string, models: readonly ModelInfo[], newId: () => string): void;
}

export interface RunStore {
  insert(run: Run): void;
  /** Same rule as `JobStore.update`: the stored version must be one lower. */
  update(run: Run): void;
  get(id: string): Run | null;
  /** Unfinished runs first, then the newest finished ones. */
  listRecent(finishedLimit: number): Run[];
  nextQueued(): Run | null;
  activeIds(): string[];
  /** Completed, failed and cancelled runs that still have their copy of the files. */
  finishedWithWorktree(): Run[];
  /** Deletes the conversation and approval parameters of runs that ended before `cutoff`; returns their ids. */
  purgeTranscripts(cutoff: number): string[];
  /** Empties the run for good and takes it out of every list and `get`; the row stays for the usage that points at it. */
  delete(id: string, now: number): void;
  /** Read separately: a prompt can be 200 000 characters long. */
  promptOf(id: string): string | null;
}

/** Jobs the local model did for Claude runs until ADR-076. Nothing adds to it; it keeps them out of the owner's own tasks. */
export interface RunHelperStore {
  ofJob(jobId: string): { runId: string } | null;
}

export interface MessageStore {
  append(runId: string, turn: number, message: Omit<RunMessage, "position" | "turn" | "createdAt">, id: string, now: number): RunMessage;
  /** The newest `limit` messages in order, and how many older ones were left out. With `kind`, only those. */
  list(runId: string, limit: number, kind?: RunMessage["kind"]): { messages: RunMessage[]; omitted: number };
  /** The order as the owner wrote it; null once the transcript was purged. */
  order(runId: string): string | null;
}

export interface WorkflowStore {
  latest(): { version: number; config: WorkflowConfig } | null;
  get(version: number): { version: number; config: WorkflowConfig } | null;
  list(limit: number): WorkflowVersion[];
  /** Returns the number of the new version. */
  insert(config: WorkflowConfig, note: string, now: number): number;
}

export interface ApprovalRecord extends Approval {
  actionParamsJson: string;
  actionHash: string;
}
export interface ApprovalStore {
  insert(approval: ApprovalRecord): void;
  get(id: string): ApprovalRecord | null;
  setStatus(id: string, status: Approval["status"], decidedAt: number): void;
  pending(): ApprovalRecord[];
  ofRun(runId: string): ApprovalRecord[];
  pendingCount(runId: string): number;
}

export interface QueueState {
  pausedUntil: number | null;
  limitType: string | null;
}
export interface QueueStore {
  get(): QueueState;
  set(state: QueueState, now: number): void;
}

export interface QuotaSnapshot {
  measuredAt: number;
  subscriptionType: string | null;
  fiveHour: { percent: number; resetsAt: number | null } | null;
  sevenDay: { percent: number; resetsAt: number | null } | null;
}
export interface QuotaStore {
  insert(id: string, snapshot: QuotaSnapshot): void;
  latest(): QuotaSnapshot | null;
}

export interface RunUsageStore {
  insert(record: UsageTurn & { id: string; runId: string; measuredAt: number }): void;
  ofRun(runId: string): { inputTokens: number; outputTokens: number; costMicros: number; durationMs: number };
  /** Our own counter: only runs started here, `provider_reported`. */
  /** Turns since `time`, per project and model. */
  summary(time: number): UsageRow[];
  since(time: number): { turns: number; inputTokens: number; outputTokens: number };
}

export interface ClaudeProviderStore {
  get(): { id: string; version: number; status: ClaudeProviderStatus["status"]; reason: ClaudeProviderStatus["reason"]; subscriptionType: string | null; detectedVersion: string | null; checkedAt: number } | null;
  save(provider: { id: string; version: number; status: ClaudeProviderStatus["status"]; reason: ClaudeProviderStatus["reason"]; subscriptionType: string | null; detectedVersion: string | null }, now: number): void;
}

import type { CalendarStore } from "./calendar/types.ts";

export interface Transaction {
  runPlans: { get(runId: string): RunPlan | null; put(runId: string, plan: RunPlan): void; guesses(): GuessCounts };
  calendar: CalendarStore;
  runs: RunStore;
  messages: MessageStore;
  runHelpers: RunHelperStore;
  approvals: ApprovalStore;
  queue: QueueStore;
  quota: QuotaStore;
  runUsage: RunUsageStore;
  claudeProvider: ClaudeProviderStore;
  jobs: JobStore;
  routing: RoutingStore;
  escalations: EscalationStore;
  usage: UsageStore;
  modelCalls: ModelCallStore;
  providers: ProviderStore;
  repositories: RepositoryStore;
  settings: SettingsStore;
  workflow: WorkflowStore;
  events: EventStore;
  evidence: EvidenceStore;
  audit: AuditStore;
}

/** Runs synchronously: SQLite has one writer, so a transaction must never span an `await`. */
export interface UnitOfWork {
  run<T>(work: (tx: Transaction) => T): T;
}

export interface Services {
  uow: UnitOfWork;
  clock: Clock;
  ids: IdGenerator;
}

export interface DirectoryInspector {
  /** Resolves symlinks and checks the directory; throws AppError VALIDATION with `details.reason`. */
  inspectGitDirectory(path: string): { realPath: string; name: string };
}

export interface ExecutableInspector {
  /** Throws AppError VALIDATION unless `path` is an absolute path to an executable file. */
  assertExecutable(path: string): void;
  findClaude(): string[];
}

export interface InputReader {
  /** Text of the job and a short title for the list. Files are read once; later changes do not matter. */
  read(source: JobSource): { text: string; title: string };
}

export interface GitInspector {
  /** Uncommitted and untracked files compared with HEAD. */
  changedFiles(repositoryPath: string): Promise<{ files: ChangedFile[]; omitted: number }>;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  format: Record<string, unknown>;
  think: boolean;
  options: { num_ctx: number; num_predict: number; temperature: number; seed: number };
}
export interface ChatAnswer {
  /** As Ollama measured them; a cold start shows in `loadMs`. */
  timings: { loadMs: number; promptMs: number; evalMs: number };
  content: string;
  doneReason: string | null;
  usage: LocalUsage;
}

/** `unavailable`: the service or the model is gone and the job can wait. `failed`: this request was refused. */
export class LocalModelError extends Error {
  readonly kind: "unavailable" | "failed";
  constructor(kind: "unavailable" | "failed", message: string, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
  }
}

export interface LocalModel {
  /** Version the contract fixtures were recorded with. */
  readonly testedVersion: string;
  version(): Promise<string>;
  listModels(): Promise<string[]>;
  loadedModels(): Promise<string[]>;
  describe(model: string): Promise<ModelInfo>;
  /** Aborting the signal closes the connection, which stops the generation (S4). */
  chat(request: ChatRequest, signal: AbortSignal): Promise<ChatAnswer>;
  unload(model: string): Promise<void>;
}

// --- Claude Code (Stage 4) ---

export type Preflight =
  | { ok: true; subscriptionType: string; version: string | null }
  | { ok: false; reason: NonNullable<ClaudeProviderStatus["reason"]>; message: string };

export type ToolOutcomeAnswer = { allow: true } | { allow: false; message: string };

/** One tool call as Claude Code asks to run it. */
export interface ToolCall {
  toolName: string;
  input: Record<string, unknown>;
}

/** Normalized provider events (blueprint 6.3). */
export type ClaudeEvent =
  | { type: "init"; sessionId: string; version: string | null }
  | { type: "assistant_text"; text: string }
  /** What one model answer cost, once per answer. Kept so that a turn that ends without a result still has its usage (ADR-032). */
  | { type: "usage"; messageId: string; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number } }
  | { type: "tool_call"; toolUseId: string; toolName: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; status: "ok" | "error"; text: string }
  /** The official signal that the usage limit is reached; `resetsAt` in ms or null. */
  | { type: "limit"; resetsAt: number | null; limitType: string | null }
  | {
      type: "result";
      ok: boolean;
      /** The turn was ended by `interrupt()`, not by a crash. */
      interrupted: boolean;
      /** Claude Code could not authenticate; a failed login arrives as `success` with `is_error` (S2). */
      authFailed: boolean;
      maxTurns: boolean;
      text: string;
      /** Tokens of this turn's process; cost is the total of the whole session (a turn is the difference). */
      usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number };
      totalCostMicros: number;
      durationMs: number;
      /** The answer in the shape that `answer` asked for. */
      output?: unknown;
    };

export interface ClaudeSessionRequest {
  /** Set when `cwd` holds a worktree of each repository of a project, and the project's vault is open to it. */
  workspace?: { project: string; vaultPath: string; folders: string[] };
  claudePath: string;
  cwd: string;
  model: string;
  prompt: string;
  resume: string | null;
  /** Claude Code's `auto` permission mode: its classifier judges what the policy defers. */
  auto?: boolean;
  /** The text of the workflow's instructions stage, added to Claude Code's own prompt; empty when the stage is off. */
  guidance: string;
  /** Folders of the plugins this task was given. */
  plugins: string[];
  /** The account's connectors this task was given; every other one stays out. */
  connectors: Connector[];
  /** A JSON schema makes this a session that only reads and answers in that shape: no shell, no edits, no project settings, not kept. */
  answer?: Record<string, unknown>;
  /** Backs the agent's `report_progress` tool. */
  reportProgress(steps: PlanStep[]): void;
  /** Synchronous verdict from the policy: used for the pre-tool hook, which sees every call. */
  policy(call: ToolCall): PolicyOutcome;
  /** Asks the owner; resolves when decided, expired or aborted. Only called when the policy says `ask`. */
  approve(call: ToolCall, outcome: PolicyOutcome, signal: AbortSignal): Promise<ToolOutcomeAnswer>;
  /** Called for a call the policy denied outright, for the audit trail. */
  onDenied(call: ToolCall, reason: string): void;
  /** Keeps what the agent saw, so the owner can look at it too. */
  onShot(shot: { tool: "browser" | "ios_simulator"; png: string; text: string }): void;
}

export interface ClaudeSession {
  events: AsyncIterable<ClaudeEvent>;
  /** Ends the running turn; the stream then ends with a `result` that has `interrupted: true`. */
  interrupt(): Promise<void>;
  close(): void;
}

/** A connector of the owner's Claude account (ADR-079). `config` is Claude Code's own and only handed back to it. */
export interface Connector { name: string; connected: boolean; config: Record<string, unknown>; tools: { name: string; readOnly: boolean }[] }

export interface ClassifyRequest { system: string; prompt: string; schema: Record<string, unknown> }

export interface ClaudeProvider {
  /** One short question to the cheapest model, without tools or a session. Rejects on any error and when `signal` fires. */
  classify(claudePath: string, request: ClassifyRequest, signal: AbortSignal): Promise<unknown>;
  /** Sends no prompt. Mandatory before every run (ADR-026). */
  preflight(claudePath: string, cwd: string): Promise<Preflight>;
  /** Sends no prompt. Null when the experimental source is gone. */
  quota(claudePath: string, cwd: string): Promise<QuotaSnapshot | null>;
  /** The connectors of the owner's Claude account. Sends no prompt. */
  connectors(claudePath: string): Promise<Connector[]>;
  open(request: ClaudeSessionRequest): ClaudeSession;
}

export interface WorktreeManager {
  /** Creates a worktree from the repository's HEAD on a new branch. */
  create(repositoryPath: string, runId: string, repositoryName: string): Promise<{ path: string; branch: string; baseCommit: string }>;
  /** A worktree of every repository, side by side in one new folder. All or nothing. */
  createWorkspace(
    repos: readonly { name: string; path: string }[], runId: string, project: string,
  ): Promise<{ path: string; branch: string; baseCommit: string; repos: { name: string; path: string; baseCommit: string }[] }>;
  /** `folder` prefixes every path, to tell the repositories of a workspace apart. */
  diff(worktreePath: string, baseCommit: string, folder?: string | null): Promise<RunDiff>;
  exists(worktreePath: string): boolean;
  delivery(repositoryPath: string, branch: string, baseCommit: string): Promise<{ commit: string; pushed: boolean } | null>;
  changedBetween(folder: string, from: string, to: string): Promise<string[]>;
  isCommitted(folder: string, tree: string, paths: readonly string[]): Promise<boolean>;
  commitPaths(folder: string, paths: readonly string[], message: string): Promise<string>;
  snapshot(folder: string): Promise<string | null>;
  snapshotDiff(folder: string, from: string, to: string): Promise<Omit<RunDiff, "baseCommit" | "vault">>;
  /** Commits what is in the worktree and fast-forwards the owner's checkout to it (ADR-031). Never merges, never overwrites. */
  integrate(options: { repositoryPath: string; worktreePath: string; branch: string; baseCommit: string; message: string }): Promise<Integration>;
  unpushedOthers(repositoryPath: string, branch: string, baseCommit: string, runBranch: string): Promise<string[]>;
  push(repositoryPath: string, branch: string): Promise<PushResult>;
  removalBlocker(options: { repositoryPath: string; worktreePath: string; baseCommit: string }): Promise<string | null>;
  remove(options: { repositoryPath: string; worktreePath: string; branch: string }): Promise<void>;
  /** Removes a run's copy and branch with everything in them. */
  discard(options: { repositoryPath: string; worktreePath: string; branch: string }): Promise<void>;
}
