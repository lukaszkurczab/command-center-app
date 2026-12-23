import { z } from "zod";

const timestamp = z.number().int().nonnegative();
const text = z.string().trim().min(1);

/** Short jobs for the local model (blueprint 7.2). Agent work belongs to Claude and is not a helper task. */
export const helperTasks = ["summarize_context", "classify", "summarize_run"] as const;
export const helperTaskSchema = z.enum(helperTasks);
export type HelperTask = z.infer<typeof helperTaskSchema>;

/**
 * What the model returns. The same schema is sent to Ollama as `format` and checks the answer, because
 * constrained decoding does not guarantee a complete answer. Error lines and changed files are missing on
 * purpose: code extracts them, the model only describes (ADR-026).
 */
export const modelOutputSchemas = {
  summarize_context: z.strictObject({
    summary: text,
    key_facts: z.array(text).min(1),
    files: z.array(text),
  }),
  classify: z.strictObject({
    kind: z.enum(["bugfix", "feature", "refactor", "tests", "docs", "research", "ops", "extraction"]),
    complexity: z.enum(["low", "medium", "high"]),
    needs_claude: z.boolean(),
    reason: text,
    /** A short title for a run, in the language of the task. Optional: older results and a model that skips it still validate. */
    title: text.max(100).optional(),
  }),
  summarize_run: z.strictObject({
    outcome: z.enum(["success", "partial", "failed", "interrupted"]),
    changes: z.array(z.strictObject({ file: text, what: text })),
    open_issues: z.array(text),
  }),
} as const satisfies Record<HelperTask, z.ZodType>;
export type ModelOutput<T extends HelperTask> = z.infer<(typeof modelOutputSchemas)[T]>;

export function modelOutputJsonSchema(task: HelperTask): Record<string, unknown> {
  const { $schema: _, ...schema } = z.toJSONSchema(modelOutputSchemas[task]);
  return schema;
}

/** Extracted by code from the complete input, so it stays true when the model overlooks something. */
export const extractedFactsSchema = z.object({
  problems: z.array(
    z.object({
      severity: z.enum(["security", "error", "warning"]),
      line: z.number().int().positive(),
      text: z.string(),
      /** Lines that differ only in numbers are reported once. */
      count: z.number().int().positive(),
    }),
  ),
  /** Distinct problems beyond the stored ones. */
  omittedProblems: z.number().int().nonnegative(),
  exitCodes: z.array(z.object({ code: z.number().int(), line: z.number().int().positive() })),
  /** From git; null when no repository was chosen. */
  changedFiles: z.array(z.object({ path: z.string(), status: z.enum(["added", "modified", "deleted", "renamed"]) })).nullable(),
  omittedChangedFiles: z.number().int().nonnegative(),
});
export type ExtractedFacts = z.infer<typeof extractedFactsSchema>;
export type Problem = ExtractedFacts["problems"][number];
export type ChangedFile = NonNullable<ExtractedFacts["changedFiles"]>[number];

export const helperResultSchema = z.discriminatedUnion("task", [
  z.object({ task: z.literal("summarize_context"), output: modelOutputSchemas.summarize_context }),
  z.object({ task: z.literal("classify"), output: modelOutputSchemas.classify }),
  z.object({
    task: z.literal("summarize_run"),
    output: modelOutputSchemas.summarize_run.omit({ changes: true }),
    /** With a repository: git decides which files are listed, and `what` is null when the model skipped one. */
    changes: z.array(z.object({ path: z.string(), status: z.string().nullable(), what: z.string().nullable() })),
    changesVerified: z.boolean(),
  }),
]);
export type HelperResult = z.infer<typeof helperResultSchema>;

export const workProviders = ["ollama", "claude_code"] as const;
export const routingDecisionSchema = z.object({
  provider: z.enum(workProviders),
  rule: z.enum(["local_helper_task", "owner_override"]),
  decidedBy: z.enum(["rule", "user"]),
  createdAt: timestamp,
});
export type RoutingDecision = z.infer<typeof routingDecisionSchema>;
export type WorkProvider = RoutingDecision["provider"];

export const jobStatuses = ["queued", "running", "completed", "failed", "cancelled", "skipped", "awaiting_claude"] as const;
export const jobStatusSchema = z.enum(jobStatuses);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const jobFailureCodes = ["INVALID_OUTPUT", "PROVIDER_UNAVAILABLE", "EXECUTION_FAILED", "TIMEOUT", "INTERRUPTED"] as const;
export type JobFailureCode = (typeof jobFailureCodes)[number];

/** Claude is never called without the owner's confirmation; until Stage 4 a proposal can only wait or be dismissed. */
export const escalationSchema = z.object({
  id: z.string(),
  reason: z.enum(["owner_override", ...jobFailureCodes]),
  status: z.enum(["pending", "dismissed"]),
  createdAt: timestamp,
  decidedAt: timestamp.nullable(),
});
export type Escalation = z.infer<typeof escalationSchema>;

/** Measured by Ollama (`local_runtime`), all attempts together. */
export const jobUsageSchema = z.object({
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  source: z.literal("local_runtime"),
});

export const jobSummarySchema = z.object({
  id: z.string(),
  task: helperTaskSchema,
  title: z.string(),
  repositoryId: z.string().nullable(),
  /** The Claude run this job helps (its judgement or summary), or null for a task the owner ordered (ADR-030). */
  runId: z.string().nullable(),
  status: jobStatusSchema,
  attempts: z.number().int(),
  routing: routingDecisionSchema,
  escalation: escalationSchema.nullable(),
  failureCode: z.enum(jobFailureCodes).nullable(),
  inputChars: z.number().int(),
  queuedAt: timestamp,
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  /** Since then title, input, facts and result are gone; numbers and decisions stay. */
  contentPurgedAt: timestamp.nullable(),
  version: z.number().int().positive(),
});
export type JobSummary = z.infer<typeof jobSummarySchema>;

export const jobDetailSchema = jobSummarySchema.extend({
  facts: extractedFactsSchema,
  /** The model saw only a selection of a long input: start, end and the surroundings of problems. */
  inputShortened: z.boolean(),
  result: helperResultSchema.nullable(),
  failureMessage: z.string().nullable(),
  routingHistory: z.array(routingDecisionSchema),
  usage: jobUsageSchema.nullable(),
  model: z.string().nullable(),
});
export type JobDetail = z.infer<typeof jobDetailSchema>;

/** Owner's decision of 2026-12-17. Counted from the last time a job was queued. */
export const contentRetentionDays = 30;

export const maxInputChars = 1_000_000;
export const jobSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), text: z.string().trim().min(1).max(maxInputChars) }),
  z.strictObject({ kind: z.literal("file"), path: z.string().min(1).max(4096) }),
]);
export type JobSource = z.infer<typeof jobSourceSchema>;

export const submitJobSchema = z.strictObject({
  task: helperTaskSchema,
  source: jobSourceSchema,
  repositoryId: z.string().nullable().default(null),
  /** The owner's override of the router, made before the job is queued. */
  provider: z.enum(workProviders).optional(),
});
export type SubmitJob = z.infer<typeof submitJobSchema>;

export const localModelStatusSchema = z.object({
  status: z.enum(["connected", "degraded", "disconnected", "unknown"]),
  reason: z.enum(["unreachable", "model_missing", "untested_version"]).nullable(),
  /** False means that queued jobs wait. An untested version still works. */
  usable: z.boolean(),
  version: z.string().nullable(),
  testedVersion: z.string(),
  model: z.string(),
  modelLoaded: z.boolean(),
  models: z.array(z.string()),
  checkedAt: timestamp.nullable(),
});
export type LocalModelStatus = z.infer<typeof localModelStatusSchema>;

/** The local model's last seven days, from its own measurements. A cold start is a load over a second. */
export const modelStatsSchema = z.object({
  calls: z.number().int(), failures: z.number().int(), inputTokens: z.number().int(), outputTokens: z.number().int(),
  coldStarts: z.number().int(), coldLoadMs: z.number().int(), answerMs: z.number().int(),
});
export type ModelStats = z.infer<typeof modelStatsSchema>;
