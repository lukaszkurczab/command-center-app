import type {
  Approval, ClaudeProviderStatus, DomainEvent, Evidence, NewDomainEvent, Repository,
  Integration, PushResult, RunDiff, RunMessage, Settings, PlanStep, GuessCounts, RunPlan, UsageDay, UsageRow, WorkflowConfig, WorkflowVersion
} from "@command-center/contracts";
import type { PolicyOutcome, Run, UsageTurn } from "./claude/run.ts";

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

/** Tasks of the local model that was removed (ADR-105). Nothing adds to them. */
export interface OldJobStore {
  /** Deletes title, input, facts, result and failure message of tasks queued before `before` for good; returns how many it emptied. */
  purgeExpired(before: number, now: number): number;
}

export interface RunStore {
  insert(run: Run): void;
  /** Same rule as `RepositoryStore.update`: the stored version must be one lower. */
  update(run: Run): void;
  get(id: string): Run | null;
  /** Unfinished runs first, then the newest finished ones. */
  listRecent(finishedLimit: number): Run[];
  nextQueued(except: string[]): Run | null;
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
  /** Tokens since `time`, per day of the machine's own time zone. */
  daily(time: number): UsageDay[];
  since(time: number): { turns: number; inputTokens: number; outputTokens: number };
}

export interface ClaudeProviderStore {
  get(): { id: string; version: number; status: ClaudeProviderStatus["status"]; reason: ClaudeProviderStatus["reason"]; subscriptionType: string | null; detectedVersion: string | null; checkedAt: number } | null;
  save(provider: { id: string; version: number; status: ClaudeProviderStatus["status"]; reason: ClaudeProviderStatus["reason"]; subscriptionType: string | null; detectedVersion: string | null }, now: number): void;
}

import type { CalendarStore } from "./calendar/types.ts";

export interface Transaction {
  runPlans: { get(runId: string): RunPlan | null; put(runId: string, plan: RunPlan): void; guesses(): GuessCounts; /** Ids of the runs this run started. */ startedBy(runId: string): string[] };
  calendar: CalendarStore;
  runs: RunStore;
  messages: MessageStore;
  approvals: ApprovalStore;
  queue: QueueStore;
  quota: QuotaStore;
  runUsage: RunUsageStore;
  claudeProvider: ClaudeProviderStore;
  oldJobs: OldJobStore;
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
  workspace?: { project: string; vaultPath: string; folders: string[]; /** The owner's own folders of the project, readable but not this run's to change. */ sources?: string[] };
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
  /** Backs `show_result`: keeps a copy of the file for the owner. Returns what to tell the agent, throws the reason it could not. */
  showResult(path: string, title: string): string;
  /** Backs `start_task`: queues another task of the same project. Resolves to what to tell the agent, rejects with the reason. */
  startTask(title: string, prompt: string): Promise<string>;
  /** Backs `other_tasks`: what the other tasks at work on the same project are doing. */
  otherTasks(): Promise<string>;
}

export interface ClaudeSession {
  events: AsyncIterable<ClaudeEvent>;
  /** Says something to Claude while it works. It reads that after the tool now running, or right after its answer. False when the turn is over. */
  send(text: string): boolean;
  /** What was sent and never read, because the turn was cut off first. */
  unread(): string[];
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

/** A run's copy of one repository. `target` is the branch its work goes to; without it the stage branch, or the one the owner is on. */
export interface RunCopy {
  repositoryPath: string;
  worktreePath: string;
  branch: string;
  baseCommit: string;
  target?: string | null;
}

/** `base` is where the run's own work starts from now on, null when that did not change; `conflict` lists the files that clash. */
export interface CaughtUp {
  moved: boolean;
  base: string | null;
  conflict: string[];
}

export interface WorktreeManager {
  /** Creates a worktree from the target branch, or the repository's HEAD, on a new branch. */
  create(repositoryPath: string, runId: string, repositoryName: string, target?: string | null): Promise<{ path: string; branch: string; baseCommit: string }>;
  /** A worktree of every repository, side by side in one new folder. All or nothing. `rules` is a file of the project's rules to copy into that folder. */
  createWorkspace(
    repos: readonly { name: string; path: string; target?: string | null }[], runId: string, project: string, rules?: string,
  ): Promise<{ path: string; branch: string; baseCommit: string; repos: { name: string; path: string; baseCommit: string }[] }>;
  /** `folder` prefixes every path, to tell the repositories of a workspace apart. */
  diff(worktreePath: string, baseCommit: string, folder?: string | null): Promise<RunDiff>;
  exists(worktreePath: string): boolean;
  delivery(copy: RunCopy): Promise<{ commit: string; pushed: boolean } | null>;
  changedBetween(folder: string, from: string, to: string, except?: readonly string[]): Promise<string[]>;
  isCommitted(folder: string, tree: string, paths: readonly string[]): Promise<boolean>;
  commitPaths(folder: string, paths: readonly string[], message: string): Promise<string | null>;
  snapshot(folder: string): Promise<string | null>;
  snapshotDiff(folder: string, from: string, to: string, except?: readonly string[]): Promise<Omit<RunDiff, "baseCommit" | "vault">>;
  /** Commits what is in the worktree and fast-forwards the target branch to it (ADR-031), in whatever folder that branch is open. Never overwrites. */
  integrate(options: RunCopy & { message: string }): Promise<Integration>;
  catchUp(options: RunCopy & { message: string; forTurn?: boolean }): Promise<CaughtUp>;
  settle(options: RunCopy & { message: string }): Promise<CaughtUp>;
  /** Takes what the remote has on the target branch into the local one, forward only. */
  pull(copy: RunCopy): Promise<void>;
  branches(repositoryPath: string): Promise<string[]>;
  unpushedOthers(copy: RunCopy): Promise<string[]>;
  push(repositoryPath: string, branch: string, commit?: string): Promise<PushResult>;
  removalBlocker(options: RunCopy): Promise<string | null>;
  remove(options: { repositoryPath: string; worktreePath: string; branch: string }): Promise<void>;
  /** Removes a run's copy and branch with everything in them. */
  discard(options: { repositoryPath: string; worktreePath: string; branch: string }): Promise<void>;
}
