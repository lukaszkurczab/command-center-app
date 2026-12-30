import { z } from "zod";

// The local model's jobs are gone (ADR-105). What stays reads their old events and empties their old content.
export const helperTasks = ["summarize_context", "classify", "summarize_run"] as const;
export const helperTaskSchema = z.enum(helperTasks);

export const workProviders = ["ollama", "claude_code"] as const;

export const jobFailureCodes = ["INVALID_OUTPUT", "PROVIDER_UNAVAILABLE", "EXECUTION_FAILED", "TIMEOUT", "INTERRUPTED"] as const;

/** Owner's decision of 2026-12-17. Counted from the last time a job was queued. */
export const contentRetentionDays = 30;
