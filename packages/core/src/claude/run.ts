import type { ClaudeModel, RunFailureCode, RunStatus } from "@command-center/contracts";

/** A run over a whole project: a worktree of every repository side by side in `worktreePath`, and the project's vault. */
export interface Workspace {
  project: string;
  vaultPath: string;
  /** The vault as it was before the first turn and after the last one (git trees). */
  vaultBase?: string;
  vaultEnd?: string;
  /** `name` is the folder name, kept in the run's folder so relative paths between repositories still work. */
  repos: { name: string; path: string; baseCommit: string | null }[];
}

/** Stored form of a run. Messages, approvals and usage live in their own tables. */
export interface Run {
  id: string;
  repositoryId: string;
  /** Null for a run in one repository. */
  workspace: Workspace | null;
  title: string;
  model: ClaudeModel;
  status: RunStatus;
  turns: number;
  /** The prompt of the turn that waits to be sent; null while a turn runs or after it ended. */
  pendingPrompt: string | null;
  externalSessionId: string | null;
  branch: string | null;
  worktreePath: string | null;
  baseCommit: string | null;
  failureCode: RunFailureCode | null;
  failureMessage: string | null;
  /** Times the runtime died (or the owner's Mac slept through a crash) while this run was active. */
  interruptions: number;
  /** Sums over all turns so far. Cost is reported by Claude Code as a session total; tokens are summed per turn. */
  cumulative: { costMicros: number; inputTokens: number; outputTokens: number };
  queuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  version: number;
}

export const runTransitions: Record<RunStatus, readonly RunStatus[]> = {
  queued: ["starting", "cancelled"],
  starting: ["running", "failed", "interrupted", "queued", "cancelled"],
  running: ["awaiting_approval", "completed", "failed", "interrupted", "queued", "cancelled"],
  awaiting_approval: ["running", "completed", "failed", "interrupted", "queued", "cancelled"],
  completed: ["queued"],
  failed: ["queued"],
  interrupted: ["queued", "cancelled"],
  // Stopping is the owner's own doing and not a verdict: the session and the copy are kept, so the run can go on.
  cancelled: ["queued"],
};

/** A run that crashes the runtime again and again must not be restarted forever. */
export const maxRunInterruptions = 3;
/** Blueprint 9.2: default expiry for approvals of background runs. */
export const approvalExpiryMs = 30 * 60_000;
/** What the owner sees when the limit signal has no reset time. */
export const fallbackPauseMs = 60 * 60_000;

/** One turn has a limit of steps; a task that needs more goes on by itself this many times before it waits for the owner. */
export const maxContinuations = 3;

export const continuePrompt = "The previous turn was interrupted. Continue where you stopped, without repeating finished work.";

export interface UsageTurn {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  costMicros: number;
  durationMs: number;
}

/** What a tool call may do, decided by code before anything runs (blueprint 9.3). */
export interface PolicyOutcome {
  /** `defer`: Claude Code's own classifier decides; should it not, the owner is asked. */
  decision: "allow" | "deny" | "ask" | "defer";
  reason: string;
  risk: "low" | "medium" | "high" | "critical";
  resources: string[];
  description: string;
  /** Set on a question the owner may answer "always"; every key must be allowed for the call to pass. */
  rules?: { key: string; label: string }[];
}
