import { z } from "zod";
import { reviewSchema } from "./review.ts";

const timestamp = z.number().int().nonnegative();

/**
 * A run is one Claude Code session in its own git worktree. Each turn (the first prompt or a later
 * follow-up) is executed by one short-lived process; `resume` continues the same session id, also after a restart.
 */
export const runStatuses = ["queued", "starting", "running", "awaiting_approval", "completed", "failed", "interrupted", "cancelled"] as const;
export const runStatusSchema = z.enum(runStatuses);
export type RunStatus = z.infer<typeof runStatusSchema>;
/** Statuses in which a Claude process exists. At most `maxParallelRuns` runs are in one of them (ADR-109). */
export const activeRunStatuses = ["starting", "running", "awaiting_approval"] as const satisfies readonly RunStatus[];

export const runFailureCodes = [
  "SUBSCRIPTION_REQUIRED", // not signed in with a subscription: nothing was sent (ADR-026)
  "AUTHENTICATION_REQUIRED",
  "PROVIDER_UNAVAILABLE",
  "WORKTREE_FAILED",
  "EXECUTION_FAILED",
  "MAX_TURNS",
  "INTERRUPTED", // the runtime died while the run was active
] as const;
export const runFailureCodeSchema = z.enum(runFailureCodes);
export type RunFailureCode = z.infer<typeof runFailureCodeSchema>;

export const claudeModels = ["haiku", "sonnet", "opus"] as const;
export const claudeModelSchema = z.enum(claudeModels);
export type ClaudeModel = z.infer<typeof claudeModelSchema>;

export const maxPromptChars = 200_000;
export const pastedImageTypes = ["png", "jpeg", "gif", "webp"] as const;
export const maxPastedBytes = 15_000_000;

export const planStepSchema = z.object({ title: z.string().max(300), status: z.enum(["pending", "in_progress", "done"]) });
/** An open task of the plan the owner can pick when the order named none. */
export const offeredTaskSchema = z.object({ id: z.string().max(100), title: z.string().max(200), status: z.string().max(60) });
export type OfferedTask = z.infer<typeof offeredTaskSchema>;
/** How a task was prepared and how far it is (ADR-042). The agent reports the steps. */
/** Tasks of the plan done one after another without a click: how many are still to start, and how many are behind (ADR-094). */
export const seriesSchema = z.object({ left: z.number().int().min(0).max(20), done: z.number().int().min(0).max(20) });
export type Series = z.infer<typeof seriesSchema>;
/** Never starts with "-", so git cannot take it for an option. */
export const branchNameSchema = z.string().trim().min(1).max(200).regex(/^[^\s\-~^:?*[\\][^\s~^:?*[\\]*$/);

export const designStageSchema = z.enum(["rules", "mockups", "code"]);
export type DesignStage = z.infer<typeof designStageSchema>;

export const runPlanSchema = z.object({
  summary: z.string().max(1_000), steps: z.array(planStepSchema).max(20), plugins: z.array(z.string().max(200)).max(100),
  /** The plan's id of the task this run does, whatever its title says. */
  task: z.string().max(100).optional(),
  /** Repository path to the branch this run starts from and goes to, where it is not the repository's usual one. */
  targets: z.record(z.string().max(500), branchNameSchema).optional(),
  delivery: z.enum(["merged", "pushed", "pr"]).optional(),
  /** The last turn left changes in the copy. */
  changed: z.boolean().optional(),
  /** The task carries text from outside (a CI log): ask as in the careful mode whatever the setting says. */
  careful: z.boolean().optional(),
  /** How the checks ended on the files as they are; absent when they have not run since the last turn. */
  verification: z.enum(["passed", "failed"]).optional(),
  /** What another Claude made of the last turn; absent when it changed nothing or the check is off. */
  review: reviewSchema.optional(),
  /** The last answer ends with a question to the owner: the run waits for them, whatever its status says. */
  question: z.string().max(500).optional(),
  /** Set while the task waits for the owner before it starts. `model` is only in runs from before ADR-076. */
  ask: z.object({ question: z.string().max(500).nullable(), model: z.enum(claudeModels).nullable(), tasks: z.array(offeredTaskSchema).max(30).optional(),
    /** Set when Haiku made the proposal: what it took the order for, and how many of the first tasks it proposes. */
    guess: z.object({ kind: z.enum(["task", "choose"]), proposed: z.number().int().positive() }).optional() }).optional(),
  /** How the owner took Haiku's proposal; counted to see whether it is worth keeping (ADR-078). */
  guess: z.object({ kind: z.enum(["task", "choose"]), accepted: z.boolean() }).optional(),
  /** The owner's answer settles what the task is, so its plugins are chosen after it. */
  pluginsDue: z.boolean().optional(),
  series: seriesSchema.optional(),
  /** The order is a review or an audit: another Claude does it once more, without seeing the first answer. */
  audit: z.enum(["due", "done"]).optional(),
  /** Work on the look goes through two yeses of the owner; no code can be written before "code". */
  design: designStageSchema.optional(),
  /** Only the series is known yet; the order still has to be prepared. */
  prepareDue: z.boolean().optional(),
  /** How many times in a row the app let the run go on after the step limit of one turn. */
  continued: z.number().int().positive().optional(),
  /** The run that started this one with `start_task`; it gets this run's report once. */
  parent: z.string().max(64).optional(),
  reported: z.boolean().optional(),
});
export type PlanStep = z.infer<typeof planStepSchema>;
export type RunPlan = z.infer<typeof runPlanSchema>;
/** What the app found out about an order before Claude starts, by rules (ADR-076) and with Haiku (ADR-078). */
export interface TaskBrief {
  /** The id of the one task the order names. */
  task: string | null;
  /** Null leaves the title cut from the order. */
  title: string | null;
  /** The full text of the one task the order names, or how to pick one from the plan; the agent gets it as well. */
  prompt: string | null;
  plugins: string[];
  /** Haiku took the order for one of these: the owner confirms it first. */
  tasks: OfferedTask[];
  /** The order only points at the plan: the agent picks one of these and says which; `title` then names the run. */
  open?: { id: string; title: string | null }[];
  guess?: NonNullable<RunPlan["ask"]>["guess"];
  /** Stages that failed; the run goes on without them. */
  problems: string[];
}

/** The lines the agent ends with (see the guidance it is given): the commit subject, what it could not check, and in a series how the task stands. */
export function reportOf(messages: readonly { kind: string; text: string }[]): { commit: string | null; unchecked: string | null; state: string | null } {
  const last = messages.findLast((m) => m.kind === "assistant")?.text.replace(/\*\*|`/g, "") ?? "";
  const line = (label: string) => new RegExp(`^\\s*${label}:\\s*(.+)$`, "m").exec(last)?.[1]?.trim() || null;
  // What was not checked may also be a list under its label.
  const list = /^\s*Niesprawdzone:[ \t]*((?:\n\s*[-*•]\s.*)+)/m.exec(last)?.[1]?.trim();
  return { commit: line("Commit")?.slice(0, 100) ?? null, unchecked: list ?? line("Niesprawdzone"), state: line("Stan") };
}

/**
 * The question the agent's last answer leaves to the owner, or null. A line "Pytanie:" or "Stan: decyzja" always counts.
 * A last line that ends with "?" counts only with `guess`, which the caller sets for a turn that changed no files: after finished work it is often just an offer.
 */
export function questionOf(report: string, guess: boolean): string | null {
  const said = reportOf([{ kind: "assistant", text: report }]);
  const line = (label: string) => new RegExp(`^\\s*${label}:\\s*(.+)$`, "m").exec(report.replace(/\*\*|`/g, ""))?.[1]?.trim() || null;
  const decision = /^decyzja\s*[—–-]?\s*(.*)$/.exec(said.state ?? "")?.[1];
  const last = report.trim().split("\n").findLast((l) => l.trim() !== "" && !/^\s*(Commit|Niesprawdzone|Stan):/.test(l))?.replace(/\*\*|`/g, "").trim() ?? "";
  const found = line("Pytanie") ?? (decision !== undefined ? decision || "decyzja" : null) ?? (guess && last.endsWith("?") ? last : null);
  return found?.slice(0, 500) ?? null;
}

export const runSummarySchema = z.object({
  id: z.string(),
  repositoryId: z.string(),
  repositoryName: z.string(),
  title: z.string(),
  plan: runPlanSchema.nullable(),
  model: claudeModelSchema,
  status: runStatusSchema,
  turns: z.number().int().nonnegative(),
  branch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  failureCode: runFailureCodeSchema.nullable(),
  failureMessage: z.string().nullable(),
  /** Why a queued run waits although Claude is free. */
  waitingFor: z.enum(["usage_limit"]).nullable(),
  pendingApprovals: z.number().int().nonnegative(),
  /** Own sum of what Claude Code reported for this run (`provider_reported`), cache reads excluded. */
  tokens: z.object({ input: z.number().int(), output: z.number().int(), source: z.literal("provider_reported") }),
  queuedAt: timestamp,
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  /** Time Claude worked in the recorded turns; the pauses between turns are not in it. */
  workMs: z.number().int().nonnegative(),
  /** Start of the turn under way; null when none is. */
  turnStartedAt: timestamp.nullable(),
  version: z.number().int().positive(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

export const messageKinds = ["user", "assistant", "tool_call", "tool_result", "system"] as const;
export const runMessageSchema = z.object({
  position: z.number().int().positive(),
  turn: z.number().int().positive(),
  kind: z.enum(messageKinds),
  text: z.string(),
  toolName: z.string().nullable(),
  toolUseId: z.string().nullable(),
  status: z.enum(["ok", "error", "denied"]).nullable(),
  createdAt: timestamp,
});
export type RunMessage = z.infer<typeof runMessageSchema>;

export const riskLevels = ["low", "medium", "high", "critical"] as const;
export const approvalStatuses = ["pending", "approved", "rejected", "expired", "cancelled"] as const;
export const approvalSchema = z.object({
  id: z.string(),
  runId: z.string(),
  toolName: z.string(),
  description: z.string(),
  /** The exact input that will run (canonical JSON, shortened for display only). */
  inputPreview: z.string(),
  risk: z.enum(riskLevels),
  resources: z.array(z.string()),
  requestedAt: timestamp,
  expiresAt: timestamp,
  status: z.enum(approvalStatuses),
  decidedAt: timestamp.nullable(),
  /** What "always allow" would cover; absent when this is something to ask about every time. */
  alwaysLabel: z.string().optional(),
});
export type Approval = z.infer<typeof approvalSchema>;

export const runDetailSchema = runSummarySchema.extend({
  messages: z.array(runMessageSchema),
  /** Older messages were left out of this answer. */
  messagesOmitted: z.number().int().nonnegative(),
  approvals: z.array(approvalSchema),
});
export type RunDetail = z.infer<typeof runDetailSchema>;

const diffFiles = z.array(z.object({ path: z.string(), status: z.enum(["added", "modified", "deleted", "renamed"]), additions: z.number().int(), deletions: z.number().int() }));
export const diffSchema = z.object({
  files: diffFiles,
  patch: z.string(),
  truncated: z.boolean(),
  baseCommit: z.string(),
  /** Set once the owner's branch has the run's commits; `files` then holds only what is new since. */
  delivered: z.enum(["merged", "pushed"]).optional(),
  /** What changed in the project's vault since the run started; it is on disk already. Absent when it cannot be told. */
  vault: z.object({ files: diffFiles, patch: z.string(), truncated: z.boolean() }).optional(),
  /** The run's vault changes are in the vault's history. */
  vaultCommitted: z.boolean().optional(),
});
export type RunDiff = z.infer<typeof diffSchema>;

export const submitRunSchema = z.strictObject({
  repositoryId: z.string().min(1).max(64),
  /** Work in every repository of this project and in its vault; `repositoryId` must be one of them. */
  project: z.string().min(1).max(120).optional(),
  prompt: z.string().trim().min(1).max(maxPromptChars),
  /** Left out: the default of the workflow's model stage. */
  model: claudeModelSchema.optional(),
  plan: runPlanSchema.extend({ title: z.string().max(120) }).optional(),
  careful: z.boolean().optional(),
  series: seriesSchema.optional(),
  /** Left out: ordinary work. */
  kind: z.enum(["audit", "design"]).optional(),
  /** Local branch to start from and merge into; left out, the repository's usual one. */
  target: branchNameSchema.optional(),
});
export type SubmitRun = z.input<typeof submitRunSchema>;

/** What the owner can see about the Claude Code installation without the app touching credentials. */
export const claudeProviderSchema = z.object({
  status: z.enum(["connected", "disconnected", "degraded", "unknown"]),
  reason: z.enum(["not_installed", "not_signed_in", "no_subscription", "check_failed"]).nullable(),
  subscriptionType: z.string().nullable(),
  version: z.string().nullable(),
  checkedAt: timestamp.nullable(),
});
export type ClaudeProviderStatus = z.infer<typeof claudeProviderSchema>;

const window = z.object({ percent: z.number().min(0).max(100), resetsAt: timestamp.nullable() });
const ownWindow = z.object({
  /** Start of the rolling window the sums cover. */
  since: timestamp,
  turns: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
});

/** When a reading of an outside source was taken and whether it still holds (ADR-062). */
export const freshnessSchema = z.object({ fetchedAt: timestamp, state: z.enum(["fresh", "stale"]), error: z.string().nullable() });
export type Freshness = z.infer<typeof freshnessSchema>;

export const claudeStatusSchema = z.object({
  provider: claudeProviderSchema,
  queue: z.object({
    /** While in the future, no run is started. Set by the official `usage_limit` signal. */
    pausedUntil: timestamp.nullable(),
    limitType: z.string().nullable(),
  }),
  /** The CLI's own view of the limit. Experimental API of the SDK: may disappear (blueprint 7.1). */
  official: z.object({ fiveHour: window.nullable(), sevenDay: window.nullable(), freshness: freshnessSchema, source: z.literal("provider_reported_experimental") }).nullable(),
  /** Our own counter from `provider_reported` usage of runs started here. Other Claude use is not included. */
  own: z.object({ fiveHour: ownWindow, sevenDay: ownWindow, source: z.literal("provider_reported") }),
});
export type ClaudeStatus = z.infer<typeof claudeStatusSchema>;

/** A picture the agent took of the screen it was checking. */
export const screenshotSchema = z.object({ at: timestamp, tool: z.enum(["browser", "ios_simulator"]), text: z.string(), png: z.string() });
export type Screenshot = z.infer<typeof screenshotSchema>;

/** A file the agent hands over as the result of its work. Each call of `show_result` is one version. */
export const taskResultSchema = z.object({ at: timestamp, title: z.string(), name: z.string(), kind: z.enum(["video", "audio", "image", "text"]), type: z.string(), size: z.number().int() });
export type TaskResult = z.infer<typeof taskResultSchema>;
/** How many tasks work at the same time (ADR-109); the rest wait in the queue. */
export const maxParallelRuns = 4;
/** How many tasks one task may start. */
export const maxStartedTasks = 4;

export const previewSourceSchema = z.enum(["ios", "browser"]);
export type PreviewSource = z.infer<typeof previewSourceSchema>;
/** One picture of the live preview; `image` (base64 JPEG) is null when nothing changed. */
export const previewFrameSchema = z.object({ seq: z.number().int(), image: z.string().nullable(), note: z.string().nullable(), url: z.string().nullable() });
export const previewDeviceSchema = z.object({ udid: z.string(), name: z.string(), system: z.string(), booted: z.boolean(), selected: z.boolean() });
export type PreviewDevice = z.infer<typeof previewDeviceSchema>;

/** A place on the picture, as a fraction of its width or height. */
const part = z.number().min(0).max(1);
export const previewInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("tap"), x: part, y: part }),
  z.strictObject({ kind: z.literal("swipe"), x: part, y: part, toX: part, toY: part }),
  z.strictObject({ kind: z.literal("text"), text: z.string().min(1).max(500) }),
  z.strictObject({ kind: z.literal("key"), key: z.enum(["Enter", "Tab", "Escape", "Backspace", "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"]) }),
  z.strictObject({ kind: z.literal("home") }),
  /** A web address, or a deep link of the app in the simulator. */
  z.strictObject({ kind: z.literal("open"), url: z.string().min(1).max(2_000), phone: z.boolean() }),
]);
export type PreviewInput = z.infer<typeof previewInputSchema>;
/** What the app hands to Claude besides the conversation. */
export const runContextSchema = z.object({ guidance: z.string(), files: z.array(z.object({ path: z.string(), chars: z.number().int() })), plugins: z.array(z.string()) });
export type RunContext = z.infer<typeof runContextSchema>;

/** Turns of the last seven days, summed per project and model. */
export const usageRowSchema = z.object({ project: z.string(), model: claudeModelSchema, turns: z.number().int(), inputTokens: z.number().int(), outputTokens: z.number().int(), workMs: z.number().int() });
export type UsageRow = z.infer<typeof usageRowSchema>;
/** Tokens of one local day, `YYYY-MM-DD`; a day without turns is absent. */
export const usageDaySchema = z.object({ day: z.string(), tokens: z.number().int() });
export type UsageDay = z.infer<typeof usageDaySchema>;

/** What happened when the owner asked to take a run's changes into the repository (ADR-031). */
export const integrationSchema = z.object({
  /** The commit that holds the run's changes; null when there was nothing to commit. */
  commit: z.string().nullable(),
  merged: z.boolean(),
  /** The branch of the owner's checkout that took the changes. */
  target: z.string().nullable(),
  /** Why it did not merge, or a note such as "already merged"; plain language. */
  reason: z.string().nullable(),
  /** The pull request that holds the changes, when the repository delivers by pull request. */
  pr: z.string().optional(),
  /** The tests run first; the merge follows by itself and is written in the run. */
  checking: z.literal(true).optional(),
});
export type Integration = z.infer<typeof integrationSchema>;

export const pushResultSchema = z.object({ pushed: z.boolean(), remote: z.string(), branch: z.string(), reason: z.string().nullable(), /** Nothing was sent: the branch also holds these commits, not of this run. */ others: z.array(z.string()).optional() });
export type PushResult = z.infer<typeof pushResultSchema>;
