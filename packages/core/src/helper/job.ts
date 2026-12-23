import type { ExtractedFacts, HelperResult, HelperTask, JobFailureCode, JobStatus } from "@command-center/contracts";

/** Stored form of a job. Routing, escalation and usage live in their own tables. */
export interface Job {
  id: string;
  task: HelperTask;
  title: string;
  repositoryId: string | null;
  inputChars: number;
  facts: ExtractedFacts;
  status: JobStatus;
  attempts: number;
  /** How often the runtime or Ollama died while this job was running. */
  interruptions: number;
  promptVersion: number;
  inputShortened: boolean;
  result: HelperResult | null;
  failureCode: JobFailureCode | null;
  failureMessage: string | null;
  queuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  contentPurgedAt: number | null;
  version: number;
}

export const jobTransitions: Record<JobStatus, readonly JobStatus[]> = {
  queued: ["running", "cancelled", "skipped", "awaiting_claude"],
  running: ["completed", "failed", "cancelled", "skipped", "queued", "awaiting_claude"],
  awaiting_claude: ["queued", "cancelled"],
  failed: ["queued", "awaiting_claude"],
  completed: [],
  cancelled: [],
  skipped: [],
};

export interface LocalUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number | null;
  durationMs: number;
}
