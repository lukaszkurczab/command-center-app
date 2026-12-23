import { z } from "zod";
import { riskLevels, runFailureCodeSchema } from "./claude.ts";
import { helperTaskSchema, jobFailureCodes, workProviders } from "./helper.ts";

export const eventSourceSchema = z.object({
  type: z.enum(["user", "system", "agent", "integration"]),
  id: z.string(),
});
export type EventSource = z.infer<typeof eventSourceSchema>;

export interface DomainEvent<T = unknown> {
  /** Global order, assigned by SQLite. Never order by `occurredAt`. */
  seq: number;
  id: string;
  eventType: string;
  eventVersion: number;
  occurredAt: number;
  recordedAt: number;
  source: EventSource;
  entity: { type: string; id: string; version: number };
  projectId: string | null;
  correlationId: string;
  causationId: string | null;
  executionId: string | null;
  idempotencyKey: string | null;
  payload: T;
  evidenceIds: string[];
}
export type NewDomainEvent<T = unknown> = Omit<DomainEvent<T>, "seq">;

export interface EventDefinition {
  /** Payload schemas by version. The highest version is the current one. */
  versions: Record<number, z.ZodType>;
  /** `upcasters[n]` turns a version n payload into version n + 1. Applied on read only. */
  upcasters?: Record<number, (payload: unknown) => unknown>;
}

export class UnknownEventError extends Error {}

export class EventRegistry {
  readonly #definitions: Record<string, EventDefinition>;

  constructor(definitions: Record<string, EventDefinition>) {
    this.#definitions = definitions;
  }

  currentVersion(eventType: string): number {
    return Math.max(...Object.keys(this.#definition(eventType).versions).map(Number));
  }

  /** Validates a payload before it is written. Only the current version may be written. */
  validateNew(eventType: string, eventVersion: number, payload: unknown): unknown {
    const current = this.currentVersion(eventType);
    if (eventVersion !== current) {
      throw new UnknownEventError(`${eventType} must be written as v${current}, got v${eventVersion}`);
    }
    return this.#schema(eventType, eventVersion).parse(payload);
  }

  /** Validates a stored payload and lifts it to the current version. */
  read(eventType: string, storedVersion: number, payload: unknown): { eventVersion: number; payload: unknown } {
    const definition = this.#definition(eventType);
    const current = this.currentVersion(eventType);
    let value = this.#schema(eventType, storedVersion).parse(payload);
    for (let version = storedVersion; version < current; version++) {
      const upcast = definition.upcasters?.[version];
      if (!upcast) throw new UnknownEventError(`${eventType}: no upcaster from v${version}`);
      value = this.#schema(eventType, version + 1).parse(upcast(value));
    }
    return { eventVersion: current, payload: value };
  }

  #definition(eventType: string): EventDefinition {
    const definition = Object.hasOwn(this.#definitions, eventType) ? this.#definitions[eventType] : undefined;
    if (!definition) throw new UnknownEventError(`Unknown event type ${eventType}`);
    return definition;
  }

  #schema(eventType: string, version: number): z.ZodType {
    const schema = this.#definition(eventType).versions[version];
    if (!schema) throw new UnknownEventError(`Unknown event ${eventType} v${version}`);
    return schema;
  }
}

const providerStatus = z.object({ provider: z.enum(workProviders), version: z.string().nullable(), reason: z.string().nullable() });
const routing = { provider: z.enum(workProviders), rule: z.string(), decidedBy: z.enum(["rule", "user"]) };

/** Event types are added together with the stage that produces them (blueprint 5.3). */
export const eventRegistry = new EventRegistry({
  "repository.connected": { versions: { 1: z.object({ name: z.string(), localPath: z.string() }) } },
  "repository.disconnected": { versions: { 1: z.object({ localPath: z.string() }) } },

  "agent.provider_connected": { versions: { 1: providerStatus } },
  "agent.provider_degraded": { versions: { 1: providerStatus } },
  "agent.provider_disconnected": { versions: { 1: providerStatus } },

  // Never the content of a job: inputs and summaries stay in `ollama_jobs`.
  "helper.job_queued": { versions: { 1: z.object({ task: helperTaskSchema, ...routing }) } },
  "helper.job_rerouted": { versions: { 1: z.object({ task: helperTaskSchema, ...routing }) } },
  "helper.job_started": { versions: { 1: z.object({ task: helperTaskSchema }) } },
  "helper.job_requeued": { versions: { 1: z.object({ task: helperTaskSchema, reason: z.string() }) } },
  "helper.job_completed": {
    versions: {
      1: z.object({
        task: helperTaskSchema,
        localInputTokens: z.number().int(),
        localOutputTokens: z.number().int(),
        originalChars: z.number().int(),
        replacementChars: z.number().int(),
      }),
    },
  },
  "helper.job_failed": { versions: { 1: z.object({ task: helperTaskSchema, code: z.enum(jobFailureCodes) }) } },
  "helper.job_cancelled": { versions: { 1: z.object({ task: helperTaskSchema }) } },
  "helper.job_skipped": { versions: { 1: z.object({ task: helperTaskSchema }) } },
  "helper.content_purged": { versions: { 1: z.object({ task: helperTaskSchema, retentionDays: z.number().int() }) } },
  "helper.job_deleted": { versions: { 1: z.object({ task: helperTaskSchema }) } },
  "helper.escalation_proposed": { versions: { 1: z.object({ jobId: z.string(), reason: z.string() }) } },
  "helper.escalation_dismissed": { versions: { 1: z.object({ jobId: z.string() }) } },

  // Runs and approvals: never prompts, answers or tool input. Those stay in `agent_messages` and `approvals`.
  "claude.run_queued": { versions: { 1: z.object({ turn: z.number().int(), model: z.string(), repositoryId: z.string() }) } },
  "claude.run_started": { versions: { 1: z.object({ turn: z.number().int(), resumed: z.boolean() }) } },
  "claude.run_completed": { versions: { 1: z.object({ turn: z.number().int(), inputTokens: z.number().int(), outputTokens: z.number().int() }) } },
  "claude.run_failed": { versions: { 1: z.object({ code: runFailureCodeSchema }) } },
  "claude.run_interrupted": { versions: { 1: z.object({ by: z.enum(["owner", "usage_limit", "max_turns", "shutdown", "runtime_lost"]) }) } },
  "claude.run_cancelled": { versions: { 1: z.object({}) } },
  "claude.run_deleted": { versions: { 1: z.object({}) } },
  "claude.run_retitled": { versions: { 1: z.object({}) } },
  "claude.approval_requested": { versions: { 1: z.object({ toolName: z.string(), risk: z.enum(riskLevels), expiresAt: z.number().int() }) } },
  "claude.approval_decided": { versions: { 1: z.object({ toolName: z.string(), status: z.enum(["approved", "rejected", "expired", "cancelled"]) }) } },
  "claude.tool_denied": { versions: { 1: z.object({ toolName: z.string(), reason: z.string() }) } },
  "claude.queue_paused": { versions: { 1: z.object({ until: z.number().int(), limitType: z.string().nullable() }) } },
  "claude.queue_resumed": { versions: { 1: z.object({ by: z.enum(["owner", "reset"]) }) } },
});
